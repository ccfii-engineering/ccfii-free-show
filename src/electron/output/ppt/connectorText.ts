const utf8 = new TextDecoder("utf-8", { fatal: true })
const cp1252 = new TextDecoder("windows-1252")

/**
 * The slideshow connector pipes are read as latin1, but the Windows connector writes the system ANSI code page (usually cp1252).
 * Re-read the original bytes so curly quotes and dashes (0x80-0x9f in cp1252) are not turned into control characters.
 * Text outside the system code page cannot be recovered here.
 */
export function decodeConnectorText(text: unknown, platform: string = process.platform): string {
    if (typeof text !== "string") return ""
    if (platform !== "win32" || !/[\u0080-ÿ]/.test(text)) return text

    const bytes = Buffer.from(text, "latin1")
    try {
        return utf8.decode(bytes)
    } catch {
        return cp1252.decode(bytes)
    }
}
