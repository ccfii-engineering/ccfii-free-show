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
