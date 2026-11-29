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
const slideshowTitle = /(slide ?show|diaporama|diashow|bildschirmpr\w*sentation|presentación|presentaci[oó]n en pantalla|presentazione|apresentação|vertoning|スライド ?ショー|幻灯片放映|슬라이드 ?쇼)/

// the deck name must stand alone, so "deck.pptx" does not match "deck2.pptx" and "deck" does not match "deck.final.pptx"
function mentions(name: string, token: string) {
    if (!token) return false
    const isWord = (char: string | undefined) => !!char && /[\p{L}\p{N}_]/u.test(char)
    let index = name.indexOf(token)
    while (index >= 0) {
        const before = name[index - 1]
        const after = name[index + token.length]
        if (!isWord(before) && !isWord(after) && after !== ".") return true
        index = name.indexOf(token, index + 1)
    }
    return false
}

// a browser title ("... - Google Chrome") is never a slideshow window, even when it contains "PowerPoint Slide Show"
const browserName = /^((google|microsoft|mozilla) )?(chrome|edge|firefox|safari|brave|opera|vivaldi|arc)( browser)?$/
function isBrowser(name: string) {
    if (/(google chrome|microsoft edge|mozilla firefox)/.test(name)) return true
    return name.split(/ [-\u2013\u2014|] /).some((part) => browserName.test(part.trim()))
}

/**
 * Find the slideshow window for a deck.
 * `match` can be selected automatically: a window of the presentation app (or with a slideshow title) that names this deck,
 * and is not the editor window ("deck.pptx - PowerPoint"). Browsers, other decks and editor windows never auto-select.
 * `choices` is everything that could be it, for the operator to pick from.
 */
export function findSlideshowWindows(windows: CaptureWindow[], fileName: string, appName: string): { match: CaptureWindow[]; choices: CaptureWindow[] } {
    const file = normalizeTitle(fileName)
    const base = normalizeTitle(baseName(fileName))
    const app = normalizeTitle(appName)
    if (!file) return { match: [], choices: [] }

    const apps = [...new Set([app, "powerpoint", "keynote"].filter(Boolean))]
    const list = windows.filter((window) => window?.name).map((window) => ({ window, name: normalizeTitle(window.name) }))

    const isDeck = (name: string) => mentions(name, file) || mentions(name, base)
    const isApp = (name: string) => apps.some((a) => name.includes(a))
    const isSlideshow = (name: string) => slideshowTitle.test(name)
    const isEditor = (name: string) => !isSlideshow(name) && (name.startsWith(file + " - ") || name.startsWith(base + " - ") || apps.some((a) => name.endsWith(" - " + a)))

    const match = list.filter(({ name }) => isDeck(name) && (isApp(name) || isSlideshow(name)) && !isEditor(name) && !isBrowser(name)).map((a) => a.window)
    const choices = list.filter(({ name }) => isDeck(name) || isApp(name)).map((a) => a.window)

    return { match, choices }
}
