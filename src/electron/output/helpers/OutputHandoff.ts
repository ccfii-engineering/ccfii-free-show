import type { BrowserWindow } from "electron"
import { setOutputAlwaysOnTop } from "./OutputAlwaysOnTop"

// Outputs that are handed off to a live PowerPoint deck: PowerPoint is fullscreen on their display and the output window must stay
// below it (not always on top, not moved to the top) until the handoff ends, whatever creates, shows, toggles or moves the output.
// EVERY change of an output window's topmost state goes through this file (topmostRoutes.test.ts checks that).

const handedOff = new Set<string>()
// what the operator set while the output was handed off: the end of the handoff applies it
const configuredDuringHandoff = new Map<string, boolean>()

/** `initial` is the value the output was configured with when the handoff started: the end applies it unless the operator changed it. */
export function setOutputHandoff(id: string, on: boolean, initial?: boolean) {
    if (on) {
        handedOff.add(id)
        if (initial !== undefined) configuredDuringHandoff.set(id, initial)
    } else {
        handedOff.delete(id)
        configuredDuringHandoff.delete(id)
    }
}

export function isOutputHandedOff(id: string) {
    return handedOff.has(id)
}

/** The handoff ends: the value the operator configured meanwhile (or undefined when nothing changed), for the restore to apply. */
export function endOutputHandoff(id: string): boolean | undefined {
    const latest = configuredDuringHandoff.get(id)
    setOutputHandoff(id, false)
    return latest
}

/** The always on top setting a window gets when it is created: the configured one, but never while the output is handed off. */
export function outputAlwaysOnTop(id: string, configured?: boolean) {
    return configured !== false && !handedOff.has(id)
}

/**
 * Apply the topmost state of an output window. While the output is handed off it is always false and the window is never moved to
 * the top; the configured value is only remembered for the end of the handoff.
 */
export function applyOutputTopmost(window: BrowserWindow, id: string, configured: boolean | undefined, options: { moveTop?: boolean } = {}) {
    if (!window || window.isDestroyed()) return

    if (handedOff.has(id)) {
        if (configured !== undefined) configuredDuringHandoff.set(id, configured)
        setOutputAlwaysOnTop(window, false)
        return
    }

    setOutputAlwaysOnTop(window, configured !== false)
    if (options.moveTop) window.moveTop()
}

/** Show an output window without taking focus: on top as configured, never above a deck it is handed off to. */
export function showOutputWindow(window: BrowserWindow, id: string, configured: boolean | undefined = true) {
    if (!window || window.isDestroyed()) return

    window.showInactive()
    applyOutputTopmost(window, id, configured, { moveTop: true })
}

/** Raise an output window (identify, bounds). Nothing happens while it is handed off. */
export function moveOutputToFront(window: BrowserWindow, id: string) {
    if (!window || window.isDestroyed() || handedOff.has(id)) return
    window.moveTop()
}
