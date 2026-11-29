// The managed copy of a deck is named "<base name> (FreeShow <token>).<ext>", so its slideshow window names this launch only.

export function safeCopyToken(token: string) {
    return String(token || "")
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 24)
}

/** "Deck.pptx" + token -> "Deck (FreeShow token)" */
export function copyBaseName(fileName: string, token: string) {
    const dot = fileName.lastIndexOf(".")
    const base = dot > 0 ? fileName.slice(0, dot) : fileName
    return `${base} (FreeShow ${safeCopyToken(token)})`
}
