import { get } from "svelte/store"
import { toRemotePptState, type RemotePptState } from "../../common/presentation/pptRemoteState"
import { REMOTE, STAGE } from "../../types/Channels"
import { getFirstOutput } from "../components/helpers/output"
import { connections, outputs, presentationData, stageShows } from "../stores"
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
