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

// a browser title ("deck.pptx - Google Chrome") is never a slideshow window, even with "PowerPoint Slide Show" in it
const browserName = /^((google|microsoft|mozilla) )?(chrome|chromium|edge|firefox|safari|brave|opera|vivaldi|arc)( browser)?$/
const presenterView = /presenter view|referentenansicht|vue de l'?animateur/

// titles are split into segments on a spaced hyphen, en dash or em dash
const segmentsOf = (name: string) => name.split(/ [-\u2013\u2014] /).map((part) => part.trim())

/**
 * "<slideshow title> - [<name>]" (macOS) or "<slideshow title> - <name>" (Windows): the name is everything after the first
 * separator, so a deck name that has its own dash ("Gratitude Changes v1.2 \u2013 Se\u00f1or") stays whole.
 */
function splitSlideshowTitle(title: string): { prefix: string; name: string } | null {
    const hyphen = title.indexOf(" - ")
    let index = hyphen
    let length = 3
    if (index < 0) {
        const dash = title.search(/ [\u2013\u2014] /)
        if (dash < 0) return null
        index = dash
    }
    const prefix = title.slice(0, index).trim()
    if (!slideshowTitle.test(prefix) && !presenterView.test(prefix)) return null

    let name = title.slice(index + length).trim()
    // Windows: "PowerPoint Slide Show - [<file name with extension> [Read-Only]] - PowerPoint"
    name = name.replace(/ [-\u2013\u2014] (powerpoint|keynote)$/, "")
    if (name.startsWith("[") && name.endsWith("]")) name = name.slice(1, -1).trim()
    // macOS: "[<name>  -  Read-Only]" (no extension, the read-only mark is a dash segment, often with double spaces)
    name = name.replace(/\s+[-\u2013\u2014]\s+(read-only|schreibgesch\u00fctzt|lecture seule|solo lectura|sola lettura|\u53ea\u8bfb|\u8aad\u307f\u53d6\u308a\u5c02\u7528)$/i, "")
    name = name.replace(/ \[(read-only|schreibgesch\u00fctzt|lecture seule|solo lectura|sola lettura|\u53ea\u8bfb|\u8aad\u307f\u53d6\u308a\u5c02\u7528)\]$/, "")
    return { prefix, name }
}

/**
 * Find the slideshow window for a deck.
 * `match` can be selected automatically. All of these must hold:
 * - the title is "<slideshow title> - [<name>]" and <name> is exactly the deck file name, its base name or the managed copy's name
 *   (so "new deck.pptx" or "deck2.pptx" do not match),
 * - it is not a Presenter View window and no segment is a browser name.
 * `choices` is everything that could be it for the operator to pick from: the slideshow window first, then Presenter View,
 * then the editor and other windows of the app.
 */
export function findSlideshowWindows(windows: CaptureWindow[], fileName: string, appName: string, copyBase?: string): { match: CaptureWindow[]; choices: CaptureWindow[] } {
    const file = normalizeTitle(fileName)
    const base = normalizeTitle(baseName(fileName))
    const app = normalizeTitle(appName)
    if (!file) return { match: [], choices: [] }

    const isDeckName = (name: string) => [name, copyOf(name)].some((value) => value === file || value === base)
    // with a launch's copy name only the window that names exactly this copy may be selected on its own (an older slideshow of a
    // deck with the same name never), "" means no launch and nothing can be selected
    const copy = copyBase === undefined ? null : normalizeTitle(copyBase)
    const extension = fileName.lastIndexOf(".") > 0 ? normalizeTitle(fileName.slice(fileName.lastIndexOf("."))) : ""
    const isThisCopy = (name: string) => copy !== null && copy !== "" && (name === copy || name === copy + extension)
    const apps = [...new Set([app, "powerpoint", "keynote"].filter(Boolean))]

    const slideshow: CaptureWindow[] = []
    const presenter: CaptureWindow[] = []
    const others: CaptureWindow[] = []
    for (const window of windows) {
        if (!window?.name) continue
        const title = normalizeTitle(window.name)
        const parts = splitSlideshowTitle(title)
        const browser = segmentsOf(title).some((part) => browserName.test(part))

        if (parts && isDeckName(parts.name) && !browser) {
            const selectable = copy === null || isThisCopy(parts.name)
            if (presenterView.test(parts.prefix)) presenter.push(window)
            else if (selectable) slideshow.push(window)
            else others.unshift(window)
        } else if (isDeckName(title) || segmentsOf(title).some((part) => isDeckName(part) || apps.includes(part)) || parts) {
            // the editor ("deck", "deck.pptx - PowerPoint"), another deck's slideshow or other windows of the app
            others.push(window)
        }
    }

    return { match: slideshow, choices: [...slideshow, ...presenter, ...others] }
}

/** A window the operator picked earlier must still be this deck's slideshow window, not a browser, the editor or Presenter View. */
export function isSavedWindowAllowed(title: string, fileName: string, appName: string, copyBase?: string) {
    return findSlideshowWindows([{ id: "saved", name: title }], fileName, appName, copyBase).match.length === 1
}

/** All windows for the chooser: likely ones first, the rest after, nothing twice. */
export function orderForChooser(windows: CaptureWindow[], likely: CaptureWindow[]): CaptureWindow[] {
    const ids = new Set(likely.map((window) => window.id))
    return [...likely, ...windows.filter((window) => window?.name && !ids.has(window.id))]
}
