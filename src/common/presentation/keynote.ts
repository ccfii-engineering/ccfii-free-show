// Keynote is not supported in Controller mode: its connector never reports a running slideshow, so a deck could never go live.
export const KEYNOTE_UNSUPPORTED = "Keynote isn't supported in Controller mode; export to PowerPoint"

export function isKeynote(program: string, deckPath: string) {
    return /keynote/i.test(program || "") || /\.key$/i.test(deckPath || "")
}
