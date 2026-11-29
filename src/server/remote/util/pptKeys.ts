export type PptKeyAction = "next" | "previous"

const next = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"]
const previous = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"]

export interface PptKeyEvent {
    key: string
    repeat?: boolean
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
    target?: unknown
}

type DomTarget = { isContentEditable?: boolean; closest?: (selector: string) => unknown }

function isTyping(raw: unknown) {
    const target = raw as DomTarget | null | undefined
    if (!target) return false
    if (target.isContentEditable) return true
    return !!target.closest?.("input, textarea, select, [contenteditable='true']")
}

/**
 * Which step a key press means while the PowerPoint view is shown. A presentation clicker sends PageDown and PageUp; "b" and "."
 * (black screen) and anything else are ignored, as are held keys, shortcuts with a modifier and typing in an input.
 */
export function pptKeyAction(event: PptKeyEvent): PptKeyAction | null {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return null
    // Space and Enter on a focused button or link are that control's own click
    if ((event.key === " " || event.key === "Enter") && (event.target as DomTarget | null | undefined)?.closest?.("button, a[href], [role='button']")) return null
    if (next.includes(event.key)) return "next"
    if (previous.includes(event.key)) return "previous"
    return null
}

/** The PowerPoint view replaces the slide view when the output shows a live deck. */
export function isPptViewShown(slideType: string | undefined, state: unknown) {
    return slideType === "ppt" && !!state
}
