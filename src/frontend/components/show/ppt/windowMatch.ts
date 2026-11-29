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

// "deck (freeshow abc123)" -> "deck", "deck (freeshow abc123).pptx" -> "deck.pptx"
function copyOf(name: string) {
    return name.replace(/ \(freeshow [a-z0-9_-]+\)(?=\.[a-z0-9]+$|$)/, "")
}

function baseName(fileName: string) {
    const dot = fileName.lastIndexOf(".")
    return dot > 0 ? fileName.slice(0, dot) : fileName
}

// "Slide Show" in the languages PowerPoint is commonly used in (the part before the file name is localized)
const slideshowTitle = /(slide ?show|diaporama|diashow|bildschirmpr\S*sentation|presentación|presentaci[oó]n en pantalla|presentazione|apresentação|vertoning|スライド ?ショー|幻灯片放映|슬라이드 ?쇼)/

// titles are split into segments on a spaced hyphen, en dash or em dash: "PowerPoint Slide Show - deck.pptx"
const segmentsOf = (name: string) => name.split(/ [-\u2013\u2014] /).map((part) => part.trim())

// a browser title ("deck.pptx - Google Chrome") is never a slideshow window, even with "PowerPoint Slide Show" in it
const browserName = /^((google|microsoft|mozilla) )?(chrome|chromium|edge|firefox|safari|brave|opera|vivaldi|arc)( browser)?$/

/**
 * Find the slideshow window for a deck.
 * `match` can be selected automatically. All of these must hold:
 * - a segment of the title equals the deck file name or its base name exactly (so "new deck.pptx" or "deck2.pptx" do not match),
 * - the title is a PowerPoint/Keynote window (an app-name segment or a localized slideshow title),
 * - it is not the editor window ("deck.pptx - PowerPoint"),
 * - no segment is a browser name.
 * `choices` is everything that could be it, for the operator to pick from.
 */
export function findSlideshowWindows(windows: CaptureWindow[], fileName: string, appName: string): { match: CaptureWindow[]; choices: CaptureWindow[] } {
    const file = normalizeTitle(fileName)
    const base = normalizeTitle(baseName(fileName))
    const app = normalizeTitle(appName)
    if (!file) return { match: [], choices: [] }

    const list = windows.filter((window) => window?.name).map((window) => ({ window, parts: analyze(window.name, file, base, app) }))

    const match = list.filter(({ parts: p }) => p.isDeck && (p.isApp || p.isSlideshow) && !p.isEditor && !p.isBrowser).map((a) => a.window)
    const choices = list.filter(({ parts: p }) => p.isDeck || p.isApp || p.isSlideshow).map((a) => a.window)

    return { match, choices }
}

// app and slideshow words are read from the segments that are not the deck name ("Diaporama.pptx - PowerPoint" is not a slideshow)
function analyze(title: string, file: string, base: string, app: string) {
    const apps = [...new Set([app, "powerpoint", "keynote"].filter(Boolean))]
    const segments = segmentsOf(normalizeTitle(title))
    // the managed copy is named "<base> (FreeShow <token>)", so its window still names the deck
    const isDeckPart = (part: string) => part === file || part === base || copyOf(part) === file || copyOf(part) === base
    const others = segments.filter((part) => !isDeckPart(part))

    const isDeck = segments.some(isDeckPart)
    const isApp = others.some((part) => apps.includes(part))
    const isSlideshow = others.some((part) => slideshowTitle.test(part))
    const isEditor = !isSlideshow && isDeckPart(segments[0]) && isApp
    const isBrowser = segments.some((part) => browserName.test(part))
    return { isDeck, isApp, isSlideshow, isEditor, isBrowser }
}

/** A window the operator picked earlier must still be this deck's window, not a browser and not the editor window. */
export function isSavedWindowAllowed(title: string, fileName: string, appName: string) {
    const parts = analyze(title, normalizeTitle(fileName), normalizeTitle(baseName(fileName)), normalizeTitle(appName))
    return parts.isDeck && !parts.isBrowser && !parts.isEditor
}

/** All windows for the chooser: likely ones first, the rest after, nothing twice. */
export function orderForChooser(windows: CaptureWindow[], likely: CaptureWindow[]): CaptureWindow[] {
    const ids = new Set(likely.map((window) => window.id))
    return [...likely, ...windows.filter((window) => window?.name && !ids.has(window.id))]
}
