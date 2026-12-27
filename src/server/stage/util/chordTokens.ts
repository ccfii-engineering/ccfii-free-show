import type { Line } from "../../../types/Show"

export type ChordToken = { kind: "chord" | "invisible"; value: string; offset?: number }

// Chords before the line run right to left. The remaining chords are anchored
// by invisible lyric characters, with any unmatched chords after the line.
export function chordTokens(line: Line): ChordToken[] {
    if (!Array.isArray(line.chords) || !line.chords.length || !Array.isArray(line.text)) return []
    const chords = line.chords.filter((chord) => chord && typeof chord.key === "string" && Number.isFinite(chord.pos))
    const before = chords.filter((chord) => chord.pos < 0).sort((a, b) => b.pos - a.pos)
    const pending = chords.filter((chord) => chord.pos >= 0)
    const tokens: ChordToken[] = before.map(({ key }, i) => ({ kind: "chord", value: key, offset: -(i + 1) }))
    let index = 0
    for (const text of line.text) {
        const value = text.value.trim().replaceAll("\n", "") || "."
        for (const letter of value.split("")) {
            const match = pending.findIndex((chord) => chord.pos === index)
            if (match >= 0) tokens.push({ kind: "chord", value: pending.splice(match, 1)[0].key })
            tokens.push({ kind: "invisible", value: letter })
            index++
        }
    }
    pending.sort((a, b) => a.pos - b.pos).forEach(({ key }, i) => tokens.push({ kind: "chord", value: key, offset: i + 1 }))
    return tokens
}

export function chordOffset(offset = 0, scale = 1) {
    if (!offset) return ""
    const distance = 60 * Math.abs(offset) * scale
    return offset < 0 ? `transform: translateX(calc(-100% - ${distance}px));` : `transform: translateX(${distance}px);`
}
