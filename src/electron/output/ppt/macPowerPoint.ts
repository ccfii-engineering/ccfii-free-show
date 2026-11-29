import { execFile } from "child_process"

// Our own PowerPoint connector for macOS. The slideshow package's Mac connector cannot be used: its open() fails, its START and STAT
// use presentations[0] (whatever deck is first), one shared queue lets a failed reply desync every later call, and its
// NeXTSTEP output encoding drops curly quotes and emoji and garbles accents.
// Every command is its own `osascript -l JavaScript` call with the deck path as an argv item (never in the script text).
// The script returns JSON.stringify(...) as its result, which osascript writes as UTF-8.

type Exec = typeof execFile

const prelude = `
function app() { return Application("Microsoft PowerPoint") }
// the slide show window of OUR presentation (full name or file name), never just the first or frontmost one
function showWindow(target) {
    const name = target.split("/").pop()
    const windows = app().slideShowWindows()
    for (const window of windows) {
        try {
            const deck = window.presentation()
            if (deck.fullName() === target || deck.name() === name) return window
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
    const decks = app().presentations()
    const name = target.split("/").pop()
    for (const deck of decks) { try { if (deck.fullName() === target) return deck } catch (e) {} }
    for (const deck of decks) { try { if (deck.name() === name) return deck } catch (e) {} }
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
        Application("Finder").open(Path(target), { using: Path("/Applications/Microsoft PowerPoint.app") })
        for (let i = 0; i < 30; i++) { if (find(target)) return "ok"; delay(0.5) }
        throw new Error("The presentation did not open")`,
    start: `
        const deck = find(argv[0])
        if (!deck) throw new Error("Presentation not loaded")
        const settings = deck.slideShowSettings
        // a plain full screen show (no Presenter View window) when the API allows it
        try { settings.showType = "slide show type speaker" } catch (e) {}
        app().runSlideShow(settings)
        return "ok"`,
    next: `view(argv[0]).goToNextSlide(); return "ok"`,
    previous: `view(argv[0]).goToPreviousSlide(); return "ok"`,
    stop: `view(argv[0]).exitSlideShow(); return "ok"`,
    // position is null on the end screen of a show
    stat: `
        if (!app().running()) return { state: "closed", position: 0, slides: 0, steps: 0 }
        const deck = find(argv[0])
        if (!deck) return { state: "running", position: 0, slides: 0, steps: 0 }
        const slides = deck.slides.length
        const window = showWindow(argv[0])
        if (window) {
            let position = null, steps = null
            try { const slide = window.slideshowView.slide; position = slide.slideNumber(); steps = slide.printSteps() } catch (e) {}
            return { state: "viewing", position: position, slides: slides, steps: steps }
        }
        let position = 1
        try { position = deck.documentWindows[0].selection.slideRange.slides[0].slideNumber() } catch (e) {}
        return { state: "editing", position: position, slides: slides, steps: 1 }`,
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

export class MacPowerPoint {
    private target = ""
    private infoCache: any = null

    constructor(private exec: Exec = execFile) {}

    private call(name: string, args: string[] = [], timeout = 4000): Promise<any> {
        return new Promise((resolve, reject) => {
            // execFile starts osascript directly, there is no shell; the script is fixed text and the path is an argument
            this.exec("osascript", ["-l", "JavaScript", "-e", buildScript(name), ...args], { timeout, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" }, (error, stdout) => {
                if (error) return reject((error as any).killed ? "presentation app did not answer" : String(error.message || error))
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
