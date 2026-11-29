/**
 * The output a stage layout follows: its own output setting when that output exists, else the first output. This is the one place
 * for the rule, used by the Stage renderer (stageTalk.ts) and by the PowerPoint broadcast (pptBroadcast.ts). Outputs are matched by
 * id; `firstOutputId` comes from getFirstOutput() (sorted by name), never from sorting the ids.
 */
export function resolveStageOutputId(layout: { settings?: { output?: string } } | null | undefined, outputsData: { [id: string]: unknown }, firstOutputId: string | undefined): string {
    const chosen = layout?.settings?.output
    return chosen && outputsData?.[chosen] ? chosen : firstOutputId || ""
}
