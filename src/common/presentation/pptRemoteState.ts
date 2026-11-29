export interface RemotePptState {
    id: string
    /** the launch this state is of: a step sent from a view that shows it carries this token */
    token?: string
    /** 1-based slide number */
    position: number
    slides: number
    title: string
    notes: string
    /** the end screen of the show ("End of slideshow"): the next step lets the app leave the show */
    ended?: boolean
    /** the clicks (animation steps) done on this slide and the total, when the app reports them */
    click?: number
    clicks?: number
    /** a slide transition is running (the position shown is the last real one) */
    transitioning?: boolean
}

const MAX_TEXT = 20000

// notes keep their lines (CR and vertical tab are line breaks), a title is one line
function toText(value: unknown, kind: "title" | "notes") {
    if (typeof value !== "string") return ""
    const lines = kind === "notes" ? value.replace(/\r\n|\r|\v/g, "\n") : value.replace(/[\r\n\v]+/g, " ").trim()
    // eslint-disable-next-line no-control-regex
    return lines.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, MAX_TEXT)
}

// "viewing" while a slideshow runs (seen on real PowerPoint for Mac); "editing", "started", "running" and "closed" mean it is not live
export function isPptLive(data: any): boolean {
    const state = data?.stat?.state
    return typeof data?.id === "string" && !!data.id && state === "viewing"
}

function tokenOf(data: any) {
    return typeof data?.token === "string" && data.token ? { token: data.token } : {}
}

function clickInfo(stat: any) {
    const click = Number(stat?.click)
    const clicks = Number(stat?.clicks)
    return Number.isFinite(click) && Number.isFinite(clicks) && clicks > 0 && click >= 0 ? { click, clicks } : {}
}

/** Reduce the PowerPoint presentation state to what the Remote shows for the current slide. */
export function toRemotePptState(data: any): RemotePptState | null {
    if (!isPptLive(data)) return null

    const slides = Number(data.stat?.slides)
    if (!Number.isFinite(slides) || slides < 1) return null

    // a null position while viewing is the end screen, never slide 1
    if (data.stat?.ended === true || data.stat?.position === null) return { id: data.id, ...tokenOf(data), position: slides, slides, title: "End of slideshow", notes: "", ended: true }

    const raw = Math.floor(Number(data.stat?.position))
    const position = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), slides) : 1

    const titles = Array.isArray(data.info?.titles) ? data.info.titles : []
    const notes = Array.isArray(data.info?.notes) ? data.info.notes : []

    return { id: data.id, ...tokenOf(data), position, slides, title: toText(titles[position - 1], "title"), notes: toText(notes[position - 1], "notes"), ...clickInfo(data.stat), ...(data.stat?.transitioning === true ? { transitioning: true } : {}) }
}
