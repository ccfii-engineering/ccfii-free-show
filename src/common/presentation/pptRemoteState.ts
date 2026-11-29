export interface RemotePptState {
    id: string
    /** 1-based slide number */
    position: number
    slides: number
    title: string
    notes: string
}

const MAX_TEXT = 20000

function toText(value: unknown) {
    if (typeof value !== "string") return ""
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, MAX_TEXT)
}

// the slideshow package reports "viewing" while a slideshow runs; "editing", "started" and "closed" mean it is not live
export function isPptLive(data: any): boolean {
    const state = data?.stat?.state
    return typeof data?.id === "string" && !!data.id && (state === "viewing" || state === "playing")
}

/** Reduce the PowerPoint presentation state to what the Remote shows for the current slide. */
export function toRemotePptState(data: any): RemotePptState | null {
    if (!isPptLive(data)) return null

    const slides = Number(data.stat?.slides)
    if (!Number.isFinite(slides) || slides < 1) return null

    const raw = Math.floor(Number(data.stat?.position))
    const position = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), slides) : 1

    const titles = Array.isArray(data.info?.titles) ? data.info.titles : []
    const notes = Array.isArray(data.info?.notes) ? data.info.notes : []

    return { id: data.id, position, slides, title: toText(titles[position - 1]), notes: toText(notes[position - 1]) }
}
