import type { OutSlide } from "../../../../types/Show"

/**
 * The output that shows this deck's ppt slide (the first one when several do).
 * Looks at the outputs that really show it, not at the first enabled output, so a deck on the second output only still counts.
 */
export function findPptOutput(outputs: { [id: string]: any }, path?: string): { outputId: string; slide: OutSlide } | null {
    const ids = Object.keys(outputs || {}).sort()
    for (const outputId of ids) {
        const output = outputs[outputId]
        if (!output || output.enabled === false || output.stageOutput) continue

        const slide = output.out?.slide
        if (slide?.type === "ppt" && (!path || slide.id === path)) return { outputId, slide }
    }
    return null
}

/**
 * Outputs that may get a window (screen id) for this launch: never a locked output, and only outputs whose slide is this
 * deck's ppt slide of the current launch token.
 */
export function pptScreenTargets(outputs: { [id: string]: any }, path: string, token: string, locked: boolean): string[] {
    if (locked || !token) return []
    return Object.keys(outputs || {}).filter((id) => {
        const slide = outputs[id]?.out?.slide
        return slide?.type === "ppt" && slide.id === path && slide.launchToken === token
    })
}
