// Where a PowerPoint show may go: the display of the FreeShow output the deck targets. PowerPoint replaces FreeShow on that
// projector while the deck runs, so it must never end up on the operator's own display or any other screen.

export interface Rect {
    x: number
    y: number
    width: number
    height: number
}

export interface ProjectorDeps {
    /** the display (id and bounds in device independent pixels) that best matches a rectangle */
    getDisplayMatching(rect: Rect): { id: number; bounds: Rect }
    /** device independent rectangle -> physical pixels (the coordinates the PowerShell connector uses) */
    dipToScreenRect(rect: Rect): Rect
    outputs: { id: string; window: { getBounds(): Rect; isDestroyed?(): boolean } }[]
    /** FreeShow's own (operator) window */
    mainBounds: Rect | null
    /** macOS only: with a single display the operator cannot be protected, the show stays fullscreen on it */
    displayCount?: number
}

export type ProjectorChoice = { ok: true; rect: Rect; displayId: number; outputIds: string[] } | { ok: false; reason: string; code: "no-output" | "same-display" }

export function chooseProjector(outputId: string | undefined, deps: ProjectorDeps): ProjectorChoice {
    const outputs = deps.outputs.filter((output) => output.window && !output.window.isDestroyed?.())
    const output = (outputId && outputs.find((entry) => entry.id === outputId)) || outputs[0]
    if (!output) return { ok: false, reason: "There is no output window to present on.", code: "no-output" }

    const display = deps.getDisplayMatching(output.window.getBounds())
    // PowerPoint must not cover FreeShow's own window (the operator's screen)
    if ((deps.displayCount ?? 2) > 1 && deps.mainBounds && deps.getDisplayMatching(deps.mainBounds).id === display.id) {
        return { ok: false, reason: "The output is on the same screen as the FreeShow window. Move the output to the projector first.", code: "same-display" }
    }

    const outputIds = outputs.filter((entry) => deps.getDisplayMatching(entry.window.getBounds()).id === display.id).map((entry) => entry.id)
    return { ok: true, rect: deps.dipToScreenRect(display.bounds), displayId: display.id, outputIds }
}
