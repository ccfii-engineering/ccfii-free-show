export interface CaptureWindow {
    id: string
    name: string
}

// compare titles without case, accents form or odd whitespace (file names can use any script)
export function normalizeTitle(text: string) {
    return String(text || "")
        .normalize("NFC")
        .replace(/[  -​ ]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase()
}

function baseName(fileName: string) {
    const dot = fileName.lastIndexOf(".")
    return dot > 0 ? fileName.slice(0, dot) : fileName
}

/**
 * Find the slideshow window for a deck.
 * The slideshow window is titled like "PowerPoint Slide Show - deck.pptx" (the text before the file name is localized),
 * the editor window like "deck.pptx - PowerPoint". Returns the best group of candidates, editor windows last.
 */
export function findSlideshowWindows(windows: CaptureWindow[], fileName: string, appName: string): CaptureWindow[] {
    const file = normalizeTitle(fileName)
    const base = normalizeTitle(baseName(fileName))
    const app = normalizeTitle(appName)
    if (!file) return []

    const list = windows.filter((window) => window?.name).map((window) => ({ window, name: normalizeTitle(window.name) }))

    // "deck.pptx - PowerPoint" or "deck - PowerPoint" is the editor, not the slideshow
    const isEditor = (name: string) => name.startsWith(file + " - ") || name.startsWith(base + " - ") || name.endsWith(" - " + app)
    const pick = (test: (name: string) => boolean) => list.filter((a) => test(a.name)).map((a) => a.window)
    const notEditor = (test: (name: string) => boolean) => pick((name) => test(name) && !isEditor(name))

    const tiers = [
        notEditor((name) => name.includes(app) && name.includes(file)),
        notEditor((name) => name.includes(app) && name.includes(base)),
        // localized slideshow titles may not contain the app name
        notEditor((name) => name.includes(file)),
        pick((name) => name.includes(app) && name.includes(base)),
        pick((name) => name.includes(app) || name.includes(base))
    ]

    return tiers.find((tier) => tier.length) || []
}
