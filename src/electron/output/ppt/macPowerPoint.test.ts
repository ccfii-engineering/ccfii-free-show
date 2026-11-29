import fs from "fs"
import os from "os"
import path from "path"
import vm from "vm"
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanupSlideImages } from "./deckCopy"
import { MacPowerPoint } from "./macPowerPoint"
import { getPdfContainerRoot } from "./pdfContainer"

// the fake osascript records the call and answers with the script's JSON result
function fakeExec(reply: (args: string[]) => string | Error) {
    return vi.fn((_file: string, args: string[], _options: any, callback: (error: Error | null, stdout?: string) => void) => {
        const result = reply(args)
        if (result instanceof Error) callback(result)
        else callback(null, result + "\n")
    }) as any
}
const ok = (response: any) => JSON.stringify({ response })
const chars = (...codes: number[]) => String.fromCodePoint(...codes)

describe("MacPowerPoint", () => {
    it("runs every command as its own osascript call with the path as an argument and a timeout", async () => {
        const exec = fakeExec(() => ok("ok"))
        const mac = new MacPowerPoint(exec)
        const deck = `/Users/tito/Tito's "Pastor's Deck" (FreeShow t1).pptx`

        await mac.open(deck)
        await mac.start()

        const [openCall, startCall] = exec.mock.calls
        expect(openCall[0]).toBe("osascript")
        expect(openCall[1].slice(0, 2)).toEqual(["-l", "JavaScript"])
        // PowerPoint opens the file itself (the Finder route did not open anything)
        expect(openCall[1][3]).not.toContain("Finder")
        expect(openCall[1][3]).toContain("app().open(Path(target))")
        expect(openCall[1][5]).toBe(deck)
        expect(openCall[1][3]).not.toContain("Pastor")
        expect(openCall[2].timeout).toBe(20000)
        expect(startCall[1][5]).toBe(deck)
        expect(startCall[1][3]).toContain("find(argv[0])")
        expect(startCall[1][3]).not.toContain("presentations[0]")
        expect(startCall[2]).not.toHaveProperty("shell")
    })

    it("puts -- before the argv so a deck name that starts with a dash is never an osascript option", async () => {
        const exec = fakeExec(() => ok("ok"))
        const mac = new MacPowerPoint(exec)
        await mac.open("-x (FreeShow t1).pptx")
        await mac.placeShow({ x: -5, y: 0, width: 10, height: 10 })

        for (const call of exec.mock.calls) {
            const args: string[] = call[1]
            expect(args.slice(0, 3)).toEqual(["-l", "JavaScript", "-e"])
            expect(args[4]).toBe("--")
        }
        expect(exec.mock.calls[0][1].slice(5)).toEqual(["-x (FreeShow t1).pptx"])
        expect(exec.mock.calls[1][1].slice(5)).toEqual(["-x (FreeShow t1).pptx", "-5", "0", "10", "10"])
    })

    it("uses a short timeout for steps and reads stat for this deck", async () => {
        const exec = fakeExec(() => ok({ state: "viewing", position: 2, slides: 4, steps: 1 }))
        const mac = new MacPowerPoint(exec)
        await mac.open("/d/Deck (FreeShow a).pptx")
        exec.mockClear()

        expect(await mac.stat()).toEqual({ state: "viewing", position: 2, slides: 4, steps: 1 })
        await mac.next()
        await mac.prev()
        await mac.stop()
        expect(exec.mock.calls.map((c: any[]) => c[2].timeout)).toEqual([4000, 4000, 4000, 4000])
        expect(exec.mock.calls[0][1][5]).toBe("/d/Deck (FreeShow a).pptx")
    })

    it("steps, stats and stops only the slide show window of its own presentation", async () => {
        const exec = fakeExec(() => ok("ok"))
        const mac = new MacPowerPoint(exec)
        await mac.open("/d/Deck (FreeShow a).pptx")
        exec.mockClear()

        await mac.next()
        await mac.prev()
        await mac.stop()
        await mac.stat()

        for (const call of exec.mock.calls) {
            const script = call[1][3]
            // the window is found by its presentation, never by position
            expect(script).not.toContain("slideShowWindows[0]")
            expect(script).toContain("showWindow")
            expect(call[1][5]).toBe("/d/Deck (FreeShow a).pptx")
        }
        // with no window of our deck the step command reports "not playing"
        expect(exec.mock.calls[0][1][3]).toContain('throw new Error("Slideshow not playing")')
        expect(exec.mock.calls[0][1][3]).toContain("view(argv[0])")
    })

    it("keeps curly quotes, accents, dashes and emoji in notes through the JSON round trip", async () => {
        const notes = [chars(0x201c) + "quoted" + chars(0x201d) + " " + chars(0x2013) + " se" + chars(0xf1) + "or " + chars(0x2014) + " " + chars(0x1f600), 'straight "quotes" fine']
        const exec = fakeExec(() => ok({ titles: ["a", "b"], notes }))
        const mac = new MacPowerPoint(exec)
        await mac.open("/d/x.pptx")

        const info = await mac.info()
        expect(info.notes).toEqual(notes)
        // read once, then reused
        await mac.info()
        expect(exec.mock.calls.filter((c: any[]) => c[1][3].includes("deck.slides.length")).length).toBe(1)
    })

    it("reports an error reply, a timeout and broken output as separate rejections", async () => {
        const mac = new MacPowerPoint(fakeExec(() => JSON.stringify({ error: "Slideshow not playing" })))
        await expect(mac.next()).rejects.toBe("Slideshow not playing")

        const killed = Object.assign(new Error("timed out"), { killed: true })
        await expect(new MacPowerPoint(fakeExec(() => killed)).stat()).rejects.toBe("presentation app did not answer")

        await expect(new MacPowerPoint(fakeExec(() => "not json")).stat()).rejects.toBe("Invalid response type from connector")
    })

    it("answers each call on its own: a failed call does not change the next reply", async () => {
        let n = 0
        const mac = new MacPowerPoint(fakeExec(() => (n++ === 0 ? new Error("boom") : ok({ state: "editing", position: 1, slides: 4, steps: 1 }))))
        await expect(mac.stat()).rejects.toBe("boom")
        await expect(mac.stat()).resolves.toMatchObject({ state: "editing" })
    })
})

// The JXA scripts run against a fake PowerPoint object model (the shapes real PowerPoint for Mac answers with)
const nfd = (text: string) => text.normalize("NFD")
function fakePowerPoint(model: { presentations: any[] | null; windows: any[] | null; running?: boolean }) {
    const opened: string[] = []
    const application = () => ({
        running: () => model.running !== false,
        presentations: () => model.presentations,
        slideShowWindows: () => model.windows,
        activate: () => {},
        open: (target: any) => opened.push(target.path),
        runSlideShow: vi.fn()
    })
    // a connector whose osascript runs the script text in a sandbox with this model
    const exec = vi.fn((_file: string, args: string[], _options: any, callback: (error: Error | null, stdout?: string) => void) => {
        if (args[0] !== "-l") return callback(null, "")
        const sandbox = { Application: application, Path: (value: string) => ({ path: value }), delay: () => {}, console: { log: () => {} }, argv: args.slice(5) }
        callback(null, String(vm.runInNewContext(args[3] + "\nrun(argv)", sandbox)) + "\n")
    }) as any
    return { exec, opened }
}
const deckObject = (name: string, folder = "/tmp/freeshow-ppt/", slides = 4) => ({ fullName: () => folder + name, name: () => name, slides: { length: slides } })
const windowFor = (deck: any, position: number | Error, steps = 2, slideIndex: number | Error | undefined = undefined) => ({
    presentation: deck,
    leftPosition: 0,
    top: 0,
    width: 100,
    height: 100,
    slideshowView: {
        currentShowPosition: () => {
            if (position instanceof Error) throw position
            return position
        },
        slide: {
            printSteps: () => steps,
            slideIndex: () => {
                if (slideIndex instanceof Error) throw slideIndex
                if (slideIndex === undefined) throw new Error("no slide index")
                return slideIndex
            }
        },
        goToNextSlide: vi.fn(),
        goToPreviousSlide: vi.fn(),
        exitSlideShow: vi.fn()
    }
})

describe("MacPowerPoint against PowerPoint's object model", () => {
    const target = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

    it("answers a closed, empty or document-less PowerPoint (null lists) without throwing", async () => {
        const closed = fakePowerPoint({ presentations: null, windows: null, running: false })
        expect(await new MacPowerPoint(closed.exec).stat()).toMatchObject({ state: "closed" })

        const none = fakePowerPoint({ presentations: null, windows: null })
        const mac = new MacPowerPoint(none.exec)
        await mac.open("/tmp/x.pptx").catch(() => {})
        expect(await mac.stat()).toEqual({ state: "running", position: 0, slides: 0, steps: 0 })
        await expect(mac.next()).rejects.toBe("Slideshow not playing")
    })

    it("finds the deck and its show window when PowerPoint names them decomposed (NFD) and the path is NFC", async () => {
        const deck = deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx"))
        const window = windowFor(deck, 3)
        const { exec } = fakePowerPoint({ presentations: [deck], windows: [window] })
        const mac = new MacPowerPoint(exec)
        mac["target"] = target

        // the window's presentation is a property: reading it as a call would throw
        expect(await mac.stat()).toEqual({ state: "viewing", position: 3, slides: 4, steps: 2 })
        await mac.next()
        await mac.prev()
        await mac.stop()
        expect(window.slideshowView.goToNextSlide).toHaveBeenCalledTimes(1)
        expect(window.slideshowView.goToPreviousSlide).toHaveBeenCalledTimes(1)
        expect(window.slideshowView.exitSlideShow).toHaveBeenCalledTimes(1)
    })

    it("reads the deck slide (not the position inside a custom show or range) for the position, keeping 0 and the end screen", async () => {
        const deck = deckObject("Se\u00f1or Deck (FreeShow t1).pptx", "/tmp/freeshow-ppt/", 4)
        // [show position, slide index, expected reported position]
        for (const [position, index, expected] of [
            [1, 3, 3],
            [2, 4, 4],
            [0, 3, 0],
            [5, 3, 5],
            [new Error("busy"), 3, 0],
            [2, new Error("no view slide"), 2],
            [2, 9, 2]
        ] as const) {
            const { exec } = fakePowerPoint({ presentations: [deck], windows: [windowFor(deck, position, 2, index)] })
            const mac = new MacPowerPoint(exec)
            mac["target"] = target
            expect(await mac.stat()).toEqual({ state: "viewing", position: expected, slides: 4, steps: 2 })
        }
    })

    it("resets the slide show range of its own copy to all slides from slide 1 before it runs the show", async () => {
        const settings: any = { rangeType: "slide show range named slideshow", startingSlide: 3, endingSlide: 4, slideShowName: "Songs 3-4", showType: "" }
        const deck = { ...deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx")), slideShowSettings: settings }
        const { exec } = fakePowerPoint({ presentations: [deck], windows: null })
        const mac = new MacPowerPoint(exec)
        mac["target"] = target
        await mac.start()

        expect(settings).toMatchObject({ rangeType: "slide show range show all", startingSlide: 1, endingSlide: 4, slideShowName: "", showType: "slide show type speaker" })
    })

    it("still runs the show when the range cannot be set", async () => {
        const settings: any = {}
        for (const key of ["rangeType", "startingSlide", "endingSlide", "slideShowName"]) {
            Object.defineProperty(settings, key, {
                set() {
                    throw new Error("read only")
                }
            })
        }
        const deck = { ...deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx")), slideShowSettings: settings }
        const { exec } = fakePowerPoint({ presentations: [deck], windows: null })
        const mac = new MacPowerPoint(exec)
        mac["target"] = target
        await expect(mac.start()).resolves.toBe("ok")
    })

    it("never steps the show of another deck", async () => {
        const other = deckObject("Other (FreeShow t9).pptx")
        const window = windowFor(other, 1)
        const { exec } = fakePowerPoint({ presentations: [deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx")), other], windows: [window] })
        const mac = new MacPowerPoint(exec)
        mac["target"] = target

        await expect(mac.next()).rejects.toBe("Slideshow not playing")
        expect(window.slideshowView.goToNextSlide).not.toHaveBeenCalled()
        expect(await mac.stat()).toMatchObject({ state: "editing" })
    })

    it("reports position 0 during a transition and slides + 1 on the end screen, a failing read is a transition", async () => {
        const deck = deckObject("Se\u00f1or Deck (FreeShow t1).pptx", "/tmp/freeshow-ppt/", 4)
        for (const [position, expected] of [
            [0, 0],
            [5, 5],
            [new Error("busy"), 0]
        ] as const) {
            const { exec } = fakePowerPoint({ presentations: [deck], windows: [windowFor(deck, position)] })
            const mac = new MacPowerPoint(exec)
            mac["target"] = target
            expect(await mac.stat()).toMatchObject({ state: "viewing", position: expected, slides: 4 })
        }
    })

    it("opens through PowerPoint itself and waits until the deck is listed", async () => {
        const deck = deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx"))
        const model = { presentations: null as any, windows: null }
        const { exec, opened } = fakePowerPoint(model)
        // the deck appears when it was asked to open
        const original = exec.getMockImplementation()!
        exec.mockImplementation((file: string, args: string[], options: any, callback: any) => {
            if (args[3]?.includes("app().open(")) model.presentations = [deck]
            return original(file, args, options, callback)
        })
        await new MacPowerPoint(exec).open(target)
        expect(opened).toEqual([target])
    })

    it("moves the show window of its deck to a rectangle", async () => {
        const deck = deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx"))
        const window = windowFor(deck, 1)
        const { exec } = fakePowerPoint({ presentations: [deck], windows: [window] })
        const mac = new MacPowerPoint(exec)
        mac["target"] = target

        await mac.placeShow({ x: 1920, y: -200, width: 2560, height: 1440 })

        expect(exec.mock.calls.at(-1)[1].slice(5)).toEqual([target, "1920", "-200", "2560", "1440"])
        expect([window.leftPosition, window.top, window.width, window.height]).toEqual([1920, -200, 2560, 1440])
    })
})

describe("MacPowerPoint slide pictures", () => {
    const homes: string[] = []
    const home = () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ppt-mac-home-"))
        homes.push(folder)
        return folder
    }
    afterEach(() => {
        vi.restoreAllMocks()
        for (const folder of homes.splice(0)) fs.rmSync(folder, { recursive: true, force: true })
    })

    // answers deckName as PowerPoint does (decomposed) and writes the PDF when the AppleScript save runs
    function exporter(writePdf: boolean, hidden: boolean[] = [false, false, false, false]) {
        const calls: string[][] = []
        const exec = vi.fn((_file: string, args: string[], _options: any, callback: (error: Error | null, stdout?: string) => void) => {
            calls.push(args)
            if (args[0] === "-l") return callback(null, ok(args[3].includes("slideShowTransition.hidden()") ? hidden : nfd("Se\u00f1or Deck (FreeShow t1).pptx")) + "\n")
            if (writePdf) fs.writeFileSync(args[4], "%PDF")
            callback(null, "")
        }) as any
        return { exec, calls }
    }

    it("Clear during a render: the finished picture is discarded, the cleaned-up folder is not created again and no file is left", async () => {
        const base = home()
        const { exec } = exporter(true)
        const root = path.join(base, "tmp")
        const folder = path.join(root, "freeshow-ppt", "images-t1")
        const file = path.join(folder, "slide-2.png")
        let finishRender!: (png: Buffer) => void
        const renderPage = vi.fn(() => new Promise<Buffer>((resolve) => (finishRender = resolve)))
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage, countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"
        fs.mkdirSync(folder, { recursive: true })
        let active = true

        const exportDone = expect(mac.exportSlide!(2, file, () => active)).rejects.toBe("no picture")
        // wait until the render is in flight
        for (let i = 0; i < 50 && !renderPage.mock.calls.length; i++) await new Promise((resolve) => setTimeout(resolve, 10))
        expect(renderPage).toHaveBeenCalled()

        // Clear: the session ends first, then the folder goes
        active = false
        await cleanupSlideImages("", root)
        expect(fs.existsSync(folder)).toBe(false)

        finishRender(Buffer.from("PNG"))
        await exportDone
        expect(fs.existsSync(folder)).toBe(false)
        expect(fs.readdirSync(path.join(root, "freeshow-ppt"))).toEqual([])
    })

    it("Clear while the picture is being written: the cleanup waits for the write, which discards itself", async () => {
        const base = home()
        const { exec } = exporter(true)
        const root = path.join(base, "tmp")
        const folder = path.join(root, "freeshow-ppt", "images-t1")
        const file = path.join(folder, "slide-2.png")
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage: async () => Buffer.from("PNG"), countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"
        let active = true
        // Clear happens as the temporary file is written, before the write's last check
        const writeFile = fs.promises.writeFile
        vi.spyOn(fs.promises, "writeFile").mockImplementation(async (...args: Parameters<typeof writeFile>) => {
            await writeFile(...args)
            active = false
            // the cleanup starts while the write is still running: it must wait for it
            cleanup = cleanupSlideImages("", root)
        })
        let cleanup: Promise<void> = Promise.resolve()
        fs.mkdirSync(folder, { recursive: true })

        await expect(mac.exportSlide!(2, file, () => active)).rejects.toBe("no picture")
        await cleanup

        expect(fs.existsSync(folder)).toBe(false)
    })

    it("a picture of a live session is written under its final name with no temporary file left", async () => {
        const base = home()
        const { exec } = exporter(true)
        const folder = path.join(base, "tmp", "freeshow-ppt", "images-t1")
        const file = path.join(folder, "slide-2.png")
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage: async () => Buffer.from("PNG"), countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        await mac.exportSlide!(2, file, () => true)

        expect(fs.readdirSync(folder)).toEqual(["slide-2.png"])
        expect(fs.readFileSync(file, "utf8")).toBe("PNG")
    })

    it("saves the deck as a PDF in PowerPoint's container with argv items only, then renders the page", async () => {
        const base = home()
        const { exec, calls } = exporter(true)
        const renderPage = vi.fn(async () => Buffer.from("PNG"))
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage, countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"
        const out = path.join(base, "images", "slide-2.png")

        await mac.exportSlide!(2, out)
        await mac.exportSlide!(3, path.join(base, "images", "slide-3.png"))

        const pdf = path.join(getPdfContainerRoot(base), "t1", "deck.pdf")
        expect(pdf).toContain(path.join("Library", "Containers", "com.microsoft.Powerpoint", "Data", "tmp", "freeshow-ppt"))
        // the PDF is made once and kept
        const saves = calls.filter((args) => args[0] === "-e")
        expect(saves).toHaveLength(1)
        expect(saves[0][0]).toBe("-e")
        expect(saves[0].slice(3)).toEqual([nfd("Se\u00f1or Deck (FreeShow t1).pptx"), pdf])
        // nothing is interpolated into the script
        expect(saves[0][1]).toContain("save (presentation deckName) in (POSIX file outPath) as save as PDF")
        expect(saves[0][1]).not.toContain("Senor")
        expect(saves[0][1]).not.toContain(base)
        expect(renderPage.mock.calls).toEqual([
            [pdf, 1],
            [pdf, 2]
        ])
        expect(fs.readFileSync(out, "utf8")).toBe("PNG")
    })

    it("makes the PDF again when it is gone", async () => {
        const base = home()
        const { exec, calls } = exporter(true)
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage: async () => Buffer.from("PNG"), countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        await mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))
        fs.rmSync(path.join(getPdfContainerRoot(base), "t1", "deck.pdf"))
        await mac.exportSlide!(2, path.join(base, "i", "slide-2.png"))

        expect(calls.filter((args) => args[0] === "-e")).toHaveLength(2)
    })

    it("skips the pictures quietly when the PDF cannot be read, and does not try again", async () => {
        const base = home()
        const info = vi.spyOn(console, "info").mockImplementation(() => {})
        const { exec, calls } = exporter(false)
        const renderPage = vi.fn(async () => Buffer.from("PNG"))
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage, countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        await expect(mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))).rejects.toBe("exports disabled")
        await expect(mac.exportSlide!(2, path.join(base, "i", "slide-2.png"))).rejects.toBe("exports disabled")

        expect(renderPage).not.toHaveBeenCalled()
        expect(info).toHaveBeenCalledTimes(1)
        expect(calls.filter((args) => args[0] === "-e")).toHaveLength(1)
    })

    it("skips the pictures when the renderer cannot read the PDF, but retries when its renderer is busy", async () => {
        const base = home()
        vi.spyOn(console, "info").mockImplementation(() => {})
        const { exec } = exporter(true)
        const errors = [new Error("Another PDF render job is already active"), new Error("Permission denied")]
        const mac = new MacPowerPoint(exec, {
            token: "t1",
            renderPage: async () => {
                throw errors.shift()
            },
            countPages: async () => 4,
            home: base
        })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        await expect(mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))).rejects.toBe("export cancelled")
        await expect(mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))).rejects.toBe("exports disabled")
        await expect(mac.exportSlide!(2, path.join(base, "i", "slide-2.png"))).rejects.toBe("exports disabled")
    })

    it("maps visible slides to PDF pages: a hidden slide gets no picture and does not shift the others", async () => {
        const base = home()
        const { exec } = exporter(true, [false, true, false, false])
        const renderPage = vi.fn(async () => Buffer.from("PNG"))
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage, countPages: async () => 3, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"
        const file = (n: number) => path.join(base, "i", `slide-${n}.png`)

        await mac.exportSlide!(1, file(1))
        await expect(mac.exportSlide!(2, file(2))).rejects.toBe("no picture")
        await mac.exportSlide!(3, file(3))
        await mac.exportSlide!(4, file(4))

        expect(renderPage.mock.calls.map((call) => call[1])).toEqual([0, 1, 2])
        expect(fs.existsSync(file(2))).toBe(false)
        // a hidden slide does not end the pictures for the others
        await mac.exportSlide!(1, file(1))
    })

    it("turns the pictures off when the PDF's page count is not the visible slide count", async () => {
        const base = home()
        const info = vi.spyOn(console, "info").mockImplementation(() => {})
        const { exec } = exporter(true, [false, true, false, false])
        const renderPage = vi.fn(async () => Buffer.from("PNG"))
        // PowerPoint kept the hidden slide in the PDF: 4 pages for 3 visible slides
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage, countPages: async () => 4, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        await expect(mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))).rejects.toBe("exports disabled")
        await expect(mac.exportSlide!(3, path.join(base, "i", "slide-3.png"))).rejects.toBe("exports disabled")
        expect(renderPage).not.toHaveBeenCalled()
        expect(info).toHaveBeenCalledTimes(1)
        expect(String(info.mock.calls[0][1])).toContain("4 pages for 3 visible slides")
    })

    it("reads the hidden flag of every slide of its own deck through slideShowTransition.hidden()", async () => {
        const slide = (hidden: boolean) => ({ slideShowTransition: { hidden: () => hidden } })
        const deck = { ...deckObject(nfd("Se\u00f1or Deck (FreeShow t1).pptx")), slides: Object.assign([slide(false), slide(true), slide(false)], { length: 3 }) }
        const { exec } = fakePowerPoint({ presentations: [deck], windows: null })
        const mac = new MacPowerPoint(exec)
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        expect(await mac["call"]("hidden", [mac["target"]])).toEqual([false, true, false])
    })

    it("boot: prepareSlideImages makes only the PDF, never counts or renders a page; the count is checked by the first background export", async () => {
        const base = home()
        const { exec, calls } = exporter(true)
        const renderPage = vi.fn(async () => Buffer.from("PNG"))
        const countPages = vi.fn(async () => 4)
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage, countPages, home: base })
        mac["target"] = "/tmp/freeshow-ppt/Se\u00f1or Deck (FreeShow t1).pptx"

        await mac.prepareSlideImages!()
        expect(calls.filter((args) => args[0] === "-e")).toHaveLength(1)
        expect(countPages).not.toHaveBeenCalled()
        expect(renderPage).not.toHaveBeenCalled()

        await mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))
        await mac.exportSlide!(2, path.join(base, "i", "slide-2.png"))
        // one PDF, one count, one render per page
        expect(calls.filter((args) => args[0] === "-e")).toHaveLength(1)
        expect(countPages).toHaveBeenCalledTimes(1)
        expect(renderPage).toHaveBeenCalledTimes(2)
    })

    it("boot: a slow or failing PDF export ends the wait after its own short timeout, never throws, and the pictures follow later", async () => {
        const base = home()
        let release = () => {}
        const slow = new Promise<void>((resolve) => (release = resolve))
        const exec = vi.fn((_file: string, args: string[], _options: any, callback: (error: Error | null, stdout?: string) => void) => {
            if (args[0] === "-l") return callback(null, ok(args[3].includes("slideShowTransition.hidden()") ? [false, false] : nfd("Deck.pptx")) + "\n")
            void slow.then(() => {
                fs.writeFileSync(args[4], "%PDF")
                callback(null, "")
            })
        }) as any
        const mac = new MacPowerPoint(exec, { token: "t1", renderPage: async () => Buffer.from("PNG"), countPages: async () => 2, home: base, prepareTimeoutMs: 30 })
        mac["target"] = "/tmp/freeshow-ppt/Deck.pptx"

        const started = Date.now()
        await mac.prepareSlideImages!()
        expect(Date.now() - started).toBeLessThan(1000)

        release()
        await mac.exportSlide!(1, path.join(base, "i", "slide-1.png"))
        expect(fs.readFileSync(path.join(base, "i", "slide-1.png"), "utf8")).toBe("PNG")

        const failing = new MacPowerPoint(exporter(false).exec, { token: "t2", renderPage: async () => Buffer.from("PNG"), countPages: async () => 2, home: base })
        failing["target"] = "/tmp/freeshow-ppt/Deck.pptx"
        await expect(failing.prepareSlideImages!()).resolves.toBeUndefined()
    })

    it("has no pictures without a renderer", () => {
        expect(new MacPowerPoint(vi.fn() as any).exportSlide).toBeUndefined()
        expect(new MacPowerPoint(vi.fn() as any).prepareSlideImages).toBeUndefined()
    })
})
