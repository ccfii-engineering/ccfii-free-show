import { execFile } from "child_process"
import fs from "fs"
import path from "path"
import { writeSlideImage } from "./deckCopy"
import { getPdfContainerRoot } from "./pdfContainer"

// Our own PowerPoint connector for macOS. The slideshow package's Mac connector cannot be used: its open() fails, its START and STAT
// use presentations[0] (whatever deck is first), one shared queue lets a failed reply desync every later call, and its
// NeXTSTEP output encoding drops curly quotes and emoji and garbles accents.
// Every command is its own `osascript -l JavaScript` call with the deck path as an argv item (never in the script text).
// The script returns JSON.stringify(...) as its result, which osascript writes as UTF-8.

type Exec = typeof execFile

// Slide pictures: PowerPoint for Mac cannot export PNG files by script, but the AppleScript form `save ... as save as PDF` writes the
// whole deck as a PDF in about 200 ms, also during a show, without renaming the deck (the JXA save is a plain Save As and renames it).
// PowerPoint is sandboxed, so the PDF goes to its container's tmp folder: a new folder anywhere else can raise a modal "Grant File Access"
// dialog. The pages are then rendered to PNG by the renderer's PDF.js (see presentation.ts).
const pdfScript = `on run argv
    set deckName to item 1 of argv
    set outPath to item 2 of argv
    tell application "Microsoft PowerPoint" to save (presentation deckName) in (POSIX file outPath) as save as PDF
end run`

export interface MacPowerPointOptions {
    /** the launch token (a safe file name part): names the picture folder in the container */
    token?: string
    /** render page `pageIndex` (0 based) of the PDF to a PNG, 960 px wide */
    renderPage?: (pdfPath: string, pageIndex: number) => Promise<Buffer>
    /** the number of pages of the PDF: when it differs from the number of visible slides no picture is shown (a wrong one is worse than none) */
    countPages?: (pdfPath: string) => Promise<number>
    home?: string
    /** boot: how long the PDF export may take before the show starts without pictures (the pictures then follow in the background) */
    prepareTimeoutMs?: number
}

const prelude = `
function app() { return Application("Microsoft PowerPoint") }
// PowerPoint answers with decomposed (NFD) names, the argument is NFC: compare both normalized
function same(a, b) { return String(a).normalize("NFC") === String(b).normalize("NFC") }
// the slide show window of OUR presentation (full name or file name), never just the first or frontmost one
// (slideShowWindows() is null when there is none, and presentation is a property of the window)
function showWindow(target) {
    const name = target.split("/").pop()
    const windows = app().slideShowWindows() || []
    for (const window of windows) {
        try {
            const deck = window.presentation
            if (same(deck.fullName(), target) || same(deck.name(), name)) return window
        } catch (e) {}
    }
    return null
}
function view(target) {
    const window = showWindow(target)
    if (!window) throw new Error("Slideshow not playing")
    return window.slideshowView
}
// the deck by its full name, else by file name (the managed copy has a unique file name)
function find(target) {
    // presentations() is null when no document is open
    const decks = app().presentations() || []
    const name = target.split("/").pop()
    for (const deck of decks) { try { if (same(deck.fullName(), target)) return deck } catch (e) {} }
    for (const deck of decks) { try { if (same(deck.name(), name)) return deck } catch (e) {} }
    return null
}
function shapeText(slide, placeholder) {
    let text = ""
    for (let i = 0; i < slide.shapes.length; i++) {
        const shape = slide.shapes[i]
        const kind = shape.placeholderType() || ""
        if (kind.match(placeholder) !== null && shape.hasTextFrame && shape.textFrame.hasText) {
            const value = shape.textFrame.textRange.content() || ""
            if (value !== "") text = text === "" ? value : text + " " + value
        }
    }
    return text
}
function run(argv) {
    try {
        return JSON.stringify({ response: command(argv) })
    } catch (e) {
        return JSON.stringify({ error: String(e && e.message ? e.message : e) })
    }
}
`

const commands: { [name: string]: string } = {
    boot: `app().activate(); return "ok"`,
    open: `
        const target = argv[0]
        // PowerPoint opens it itself (synchronous, needs no file manager permission)
        app().open(Path(target))
        for (let i = 0; i < 30; i++) { if (find(target)) return "ok"; delay(0.5) }
        throw new Error("The presentation did not open")`,
    start: `
        const deck = find(argv[0])
        if (!deck) throw new Error("Presentation not loaded")
        const settings = deck.slideShowSettings
        // our managed copy always plays the WHOLE deck from slide 1 (a custom show or a slide range saved in the deck would make the
        // show position differ from the deck slide number); the copy is never saved, so this never reaches a file. A failure only logs
        for (const [key, value] of [["rangeType", "slide show range show all"], ["startingSlide", 1], ["endingSlide", deck.slides.length], ["slideShowName", ""]]) {
            try { settings[key] = value } catch (e) { console.log("slide show range " + key + ": " + e) }
        }
        // a plain full screen show (no Presenter View window) when the API allows it
        try { settings.showType = "slide show type speaker" } catch (e) {}
        app().runSlideShow(settings)
        return "ok"`,
    next: `view(argv[0]).goToNextSlide(); return "ok"`,
    previous: `view(argv[0]).goToPreviousSlide(); return "ok"`,
    stop: `view(argv[0]).exitSlideShow(); return "ok"`,
    // viewing: position is currentShowPosition (0 during a transition, slides + 1 on the end screen)
    stat: `
        if (!app().running()) return { state: "closed", position: 0, slides: 0, steps: 0 }
        const deck = find(argv[0])
        if (!deck) return { state: "running", position: 0, slides: 0, steps: 0 }
        const slides = deck.slides.length
        const window = showWindow(argv[0])
        if (window) {
            // a read that fails counts as a transition (0), never as the end screen
            let position = 0, steps = null
            const view = window.slideshowView
            try { position = view.currentShowPosition() } catch (e) {}
            // currentShowPosition counts inside the show (a custom show or range): notes and pictures need the deck slide. 0 (a
            // transition) and the end screen (past the last slide) stay as they are
            if (position > 0 && position <= slides) {
                try {
                    const index = view.slide.slideIndex()
                    if (Number.isInteger(index) && index >= 1 && index <= slides) position = index
                } catch (e) {}
            }
            try { steps = view.slide.printSteps() } catch (e) {}
            return { state: "viewing", position: position, slides: slides, steps: steps }
        }
        let position = 1
        try { position = deck.documentWindows[0].selection.slideRange.slides[0].slideNumber() } catch (e) {}
        return { state: "editing", position: position, slides: slides, steps: 1 }`,
    // the file name PowerPoint gives our deck (decomposed, as PowerPoint compares it) for the AppleScript PDF export
    deckName: `
        const deck = find(argv[0])
        if (!deck) throw new Error("Presentation not loaded")
        return deck.name()`,
    // the hidden flag of every slide (the PDF export leaves hidden slides out)
    hidden: `
        const deck = find(argv[0])
        if (!deck) throw new Error("Presentation not loaded")
        const flags = []
        for (let i = 0; i < deck.slides.length; i++) flags.push(deck.slides[i].slideShowTransition.hidden() === true)
        return flags`,
    // moves the slide show window of our deck to a rectangle (points, origin top left of the primary display)
    place: `
        let window = null
        for (let i = 0; i < 20 && !window; i++) { window = showWindow(argv[0]); if (!window) delay(0.2) }
        if (!window) throw new Error("Slideshow not playing")
        window.leftPosition = Number(argv[1])
        window.top = Number(argv[2])
        window.width = Number(argv[3])
        window.height = Number(argv[4])
        return "ok"`,
    info: `
        const deck = find(argv[0])
        if (!deck) throw new Error("No active presentation")
        const titles = [], notes = []
        for (let i = 0; i < deck.slides.length; i++) {
            titles.push(shapeText(deck.slides[i], / title placeholder/))
            notes.push(shapeText(deck.slides[i].notesPage, /body placeholder/).replace(/\\r/g, "\\n"))
        }
        return { titles: titles, notes: notes }`
}

function buildScript(name: string) {
    return `${prelude}\nfunction command(argv) { return (function () {${commands[name]}})() }`
}

// the exported PDF and, per slide (0 based), the 0 based PDF page that shows it (undefined for a hidden slide)
interface PdfPages {
    file: string
    pageOf: (number | undefined)[]
    visible: number
    /** the page count was checked against the visible slides (a render job: done in the background, never during boot) */
    checked?: Promise<void>
}

export class MacPowerPoint {
    private target = ""
    private infoCache: any = null

    private pdf: Promise<PdfPages> | null = null
    private picturesOff = false

    constructor(
        private exec: Exec = execFile,
        private options: MacPowerPointOptions = {}
    ) {
        // pictures need a renderer; without one the Deck has no exportSlide at all
        if (!options.renderPage) {
            this.exportSlide = undefined
            this.prepareSlideImages = undefined
        }
    }

    private call(name: string, args: string[] = [], timeout = 4000): Promise<any> {
        // `--` ends the options: an argument that starts with "-" (a deck named "-x.pptx") is never read as an osascript option
        return this.run(["-l", "JavaScript", "-e", buildScript(name), "--", ...args], timeout)
    }

    private run(osascriptArgs: string[], timeout: number): Promise<any> {
        return new Promise((resolve, reject) => {
            // execFile starts osascript directly, there is no shell; the script is fixed text and the path is an argument
            this.exec("osascript", osascriptArgs, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" }, (error, stdout) => {
                if (error) return reject((error as any).killed ? "presentation app did not answer" : String(error.message || error))
                // the AppleScript export prints nothing useful
                if (osascriptArgs[0] !== "-l") return resolve(undefined)
                try {
                    const result = JSON.parse(String(stdout).trim())
                    if (result.error !== undefined) reject(String(result.error))
                    else resolve(result.response)
                } catch {
                    reject("Invalid response type from connector")
                }
            })
        })
    }

    boot() {
        return this.call("boot", [], 20000)
    }
    async open(path: string) {
        this.target = path
        this.infoCache = null
        await this.call("open", [path], 20000)
    }
    start() {
        return this.call("start", [this.target], 20000)
    }
    next() {
        return this.call("next", [this.target])
    }
    prev() {
        return this.call("previous", [this.target])
    }
    stop() {
        return this.call("stop", [this.target])
    }
    stat() {
        return this.call("stat", [this.target])
    }
    // titles and notes do not change during a show: read once (it is many AppleEvents), then reuse
    async info() {
        if (this.infoCache) return this.infoCache
        const info = await this.call("info", [this.target], 20000)
        this.infoCache = info
        return info
    }
    /** Move the slide show window of our deck onto a display (points, global coordinates, origin top left of the primary display). */
    async placeShow(rect: { x: number; y: number; width: number; height: number }) {
        await this.call("place", [this.target, String(Math.round(rect.x)), String(Math.round(rect.y)), String(Math.round(rect.width)), String(Math.round(rect.height))], 10000)
    }

    /**
     * Picture `index` (1 based) of the deck. The deck is saved once as a PDF in PowerPoint's container (and the PDF is made again only
     * when it is gone), the page is rendered by the renderer. The PDF leaves out hidden slides, so the page of a slide is its position
     * among the visible ones and a hidden slide gets no picture. Any failure to make or read the PDF, or a page count that does not
     * match the visible slides, ends the pictures ("exports disabled"): the show and the remote work without them, nothing is shown
     * to the operator.
     */
    exportSlide?: (index: number, file: string, isActive?: () => boolean) => Promise<void> = async (index, file, isActive = () => true) => {
        if (this.picturesOff) throw "exports disabled"
        // the session is over (Stop, Clear, another launch): nothing is made for it
        if (!isActive()) throw "no picture"
        try {
            const pages = await this.ensurePdf()
            const { file: pdf, pageOf } = pages
            await this.checkPageCount(pages)
            const page = pageOf[index - 1]
            if (page === undefined) throw "no picture"
            const png = await this.options.renderPage!(pdf, page)
            // a picture that finishes after Clear is discarded, and the cleaned-up folder is never created again
            if (!(await writeSlideImage(file, png, isActive))) throw "no picture"
        } catch (err) {
            // a hidden slide has no picture, the others are not affected
            if (err === "no picture") throw err
            // the renderer is busy with another PDF job: try again later
            if (String(err).includes("already active")) throw "export cancelled"
            this.picturesOff = true
            console.info("Slide pictures are not available on this Mac:", err)
            throw "exports disabled"
        }
    }

    /**
     * Boot: only PowerPoint's own PDF export (about 0.2 s), never page rendering, so the show cannot wait for the renderer. It gets its
     * own short timeout; when it fails or is slow the show starts without pictures and the background pump goes on from there.
     */
    prepareSlideImages? = async (): Promise<void> => {
        if (this.picturesOff) return
        const ready = this.ensurePdf().then(
            () => {},
            () => {}
        )
        let timer: NodeJS.Timeout | undefined
        const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, this.options.prepareTimeoutMs ?? 3000)))
        await Promise.race([ready, timeout]).finally(() => clearTimeout(timer))
    }

    // a mismatch (a wrong picture is worse than none) throws an Error: the pictures are turned off by the caller
    private async checkPageCount(pages: PdfPages) {
        const countPages = this.options.countPages
        if (!countPages) return
        if (!pages.checked) {
            pages.checked = countPages(pages.file).then((count) => {
                if (count !== pages.visible) throw new Error(`The PDF has ${count} pages for ${pages.visible} visible slides`)
            })
            // a failed check is tried again by the next export (a busy renderer), a mismatch ends the pictures
            pages.checked.catch(() => (pages.checked = undefined))
        }
        await pages.checked
    }

    private async ensurePdf(): Promise<PdfPages> {
        if (this.pdf) {
            const known = await this.pdf
            try {
                await fs.promises.access(known.file)
                return known
            } catch {
                // the PDF is gone: made again below
            }
        }
        const made = this.makePdf()
        this.pdf = made
        try {
            return await made
        } catch (err) {
            this.pdf = null
            throw err
        }
    }

    private async makePdf(): Promise<PdfPages> {
        const folder = path.join(getPdfContainerRoot(this.options.home), this.options.token || "x")
        await fs.promises.mkdir(folder, { recursive: true })
        const pdf = path.join(folder, "deck.pdf")
        const name = await this.call("deckName", [this.target], 10000)
        // the name PowerPoint reported (as it compares it) and the output path are argv items, never part of the script text
        await this.run(["-e", pdfScript, "--", String(name), pdf], 20000)
        // the file must really exist and be readable by us (macOS can protect other apps' data)
        await fs.promises.access(pdf, fs.constants.R_OK)

        const hidden: boolean[] = await this.call("hidden", [this.target], 20000)
        const pageOf: (number | undefined)[] = []
        let visible = 0
        for (const isHidden of hidden) pageOf.push(isHidden ? undefined : visible++)
        return { file: pdf, pageOf, visible }
    }

    // closing is closeDeck.ts (never saves)
    async close() {}
    first() {
        return Promise.reject("not supported")
    }
    last() {
        return Promise.reject("not supported")
    }
    end() {}
}
