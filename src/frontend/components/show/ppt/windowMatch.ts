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

    const apps = [...new Set([app, "powerpoint", "keynote"].filter(Boolean))]
    const list = windows.filter((window) => window?.name).map((window) => ({ window, segments: segmentsOf(normalizeTitle(window.name)) }))

    const isDeck = (segments: string[]) => segments.some((part) => part === file || part === base)
    const isApp = (segments: string[]) => segments.some((part) => apps.includes(part))
    const isSlideshow = (segments: string[]) => segments.some((part) => slideshowTitle.test(part))
    const isEditor = (segments: string[]) => !isSlideshow(segments) && (segments[0] === file || segments[0] === base) && isApp(segments.slice(1))
    const isBrowser = (segments: string[]) => segments.some((part) => browserName.test(part))

    const match = list.filter(({ segments }) => isDeck(segments) && (isApp(segments) || isSlideshow(segments)) && !isEditor(segments) && !isBrowser(segments)).map((a) => a.window)
    const choices = list.filter(({ segments }) => isDeck(segments) || isApp(segments) || isSlideshow(segments)).map((a) => a.window)

    return { match, choices }
}
