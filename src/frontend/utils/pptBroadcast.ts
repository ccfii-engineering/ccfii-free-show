import { get } from "svelte/store"
import { toRemotePptState, type RemotePptState } from "../../common/presentation/pptRemoteState"
import { CONTROLLER, REMOTE, STAGE } from "../../types/Channels"
import { Main } from "../../types/IPC/Main"
import { getFirstOutput } from "../components/helpers/output"
import { connections, outputs, presentationData, stageShows } from "../stores"
import { requestMainResult } from "../IPC/main"
import { isRemoteConnectionAuthorized } from "./remoteAccess"
import { resolveStageOutputId } from "./stageOutput"

// a Stage connection is allowed once it opened a layout (that checks the layout password)
function isStageConnectionAuthorized(connection: any) {
    return !!connection?.active
}

/** Which slide items a stage layout shows (enabled ones): notes, slide text (the title) and the slide number tracker. */
export function stageItemKinds(layout: any) {
    const kinds = { notes: false, text: false, tracker: false }
    Object.entries(layout?.items || {}).forEach(([id, item]: [string, any]) => {
        if (item?.enabled === false) return
        const type = item?.type || ""
        if (type === "slide_notes" || id.includes("notes")) kinds.notes = true
        else if (type === "slide_tracker" || id.includes("slide_tracker")) kinds.tracker = true
        else if (type === "slide_text" || id.includes("slide")) kinds.text = true
    })
    return kinds
}

/**
 * What a stage layout may get of the live deck: nothing unless it follows the output the deck is on and shows slide notes, text or
 * the slide number; the notes only when it has a notes item. A layout on another output never gets another output's notes.
 */
export function pptStateForStageLayout(state: RemotePptState | null, layout: any, deckOutputId: string, layoutOutputId: string): RemotePptState | null {
    if (!state || !layout || !deckOutputId || deckOutputId !== layoutOutputId) return null

    const kinds = stageItemKinds(layout)
    if (!kinds.notes && !kinds.text && !kinds.tracker) return null
    return kinds.notes ? state : { ...state, notes: "" }
}

function stageStateFor(state: RemotePptState | null, connection: any) {
    const layout = get(stageShows)[connection?.active]
    const outputsData = get(outputs)
    // the same output rule as the Stage renderer, matched by output id
    const layoutOutputId = resolveStageOutputId(layout, outputsData, getFirstOutput()?.id)
    const output = outputsData[layoutOutputId] as any
    const slide = output?.out?.slide
    // the deck counts only on an enabled output whose ppt slide belongs to the current live launch (an old slide left on another output does not)
    const liveToken = get(presentationData)?.token
    const deckOutputId = state && output?.enabled !== false && slide?.type === "ppt" && slide.id === state.id && !!liveToken && slide.launchToken === liveToken ? layoutOutputId : ""
    return pptStateForStageLayout(state, layout, deckOutputId, layoutOutputId)
}

/** Send the PowerPoint state (slide notes!) only to connections that already passed authorization. */
export function sendPptStateToAuthorized() {
    const state = toRemotePptState(get(presentationData))
    const all = get(connections)

    Object.keys(all.REMOTE || {}).forEach((id) => {
        if (isRemoteConnectionAuthorized(id)) window.api.send(REMOTE, { id, channel: "PPT_STATE", data: state })
    })
    // each Stage connection gets what its own layout may show, or null to clear what it had
    Object.entries(all.STAGE || {}).forEach(([id, connection]) => {
        if (isStageConnectionAuthorized(connection)) window.api.send(STAGE, { id, channel: "PPT_STATE", data: stageStateFor(state, connection) })
    })
}

/** The state for one Stage connection that just opened a layout (after its password check). */
export function sendPptStateToStageConnection(connectionId: string) {
    const connection = get(connections).STAGE?.[connectionId]
    if (!isStageConnectionAuthorized(connection)) return
    window.api.send(STAGE, { id: connectionId, channel: "PPT_STATE", data: stageStateFor(toRemotePptState(get(presentationData)), connection) })
}

// ---- slide pictures ----
// The pictures are files of the main process (our own picture folders). They are read as data URLs and pushed to the same
// authorized connections that get the notes (Remote: entered, Controller: subscribed), and only when they change for a connection.

export interface PptImages {
    id: string
    position: number
    current: string | null
    next: string | null
}

const imageCache = new Map<string, string>()
const sentImages = new Map<string, string>()

async function loadImage(file: string | null | undefined): Promise<string | null> {
    if (!file) return null
    const cached = imageCache.get(file)
    if (cached) return cached

    const result = await requestMainResult(Main.PPT_SLIDE_IMAGE, { path: file })
    if (result.status !== "success" || !result.data) return null

    // only the last few pictures are kept
    imageCache.set(file, result.data)
    while (imageCache.size > 6) imageCache.delete(imageCache.keys().next().value as string)
    return result.data
}

function imageTargets() {
    const all = get(connections)
    return [
        ...Object.keys(all.REMOTE || {})
            .filter((id) => isRemoteConnectionAuthorized(id))
            .map((id) => ({ client: REMOTE, id })),
        ...Object.entries(all.CONTROLLER || {})
            .filter(([, connection]: [string, any]) => !!connection?.presenter)
            .map(([id]) => ({ client: CONTROLLER, id }))
    ]
}

/** Push the pictures of the current and the next slide to the authorized connections whose pictures changed (null clears them). */
export async function sendPptImages(only?: { client: typeof REMOTE | typeof CONTROLLER; id: string }) {
    const data: any = get(presentationData)
    const state = toRemotePptState(data)
    const files = state && !state.ended ? data.images : null
    const key = state ? `${data.token}|${state.id}|${state.position}|${files?.current ?? ""}|${files?.next ?? ""}` : "none"

    let targets = imageTargets()
    if (only) targets = targets.filter((target) => target.client === only.client && target.id === only.id)
    targets = targets.filter((target) => sentImages.get(target.client + ":" + target.id) !== key)
    // forget connections that are gone
    const live = new Set(imageTargets().map((target) => target.client + ":" + target.id))
    sentImages.forEach((_value, name) => {
        if (!live.has(name)) sentImages.delete(name)
    })
    if (!targets.length) return

    let message: PptImages | null = null
    if (state && files) {
        const [current, next] = await Promise.all([loadImage(files.current), loadImage(files.next)])
        // the state moved on while the pictures were read: the next push has the right ones
        if (get(presentationData) !== data) return
        if (current || next) message = { id: state.id, position: state.position, current, next }
    }

    targets.forEach((target) => {
        sentImages.set(target.client + ":" + target.id, key)
        window.api.send(target.client, { id: target.id, channel: "PPT_IMAGES", data: message })
    })
}
