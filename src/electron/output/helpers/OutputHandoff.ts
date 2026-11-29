// Outputs that are handed off to a live PowerPoint deck: PowerPoint is fullscreen on their display and the output window must stay
// below it (not always on top, not moved to the top) until the handoff ends, whatever shows or toggles the output meanwhile.

const handedOff = new Set<string>()

export function setOutputHandoff(id: string, on: boolean) {
    if (on) handedOff.add(id)
    else handedOff.delete(id)
}

export function isOutputHandedOff(id: string) {
    return handedOff.has(id)
}

/** The always on top setting a window gets when it is created or shown: the configured one, but never while the output is handed off. */
export function outputAlwaysOnTop(id: string, configured?: boolean) {
    return configured !== false && !handedOff.has(id)
}
