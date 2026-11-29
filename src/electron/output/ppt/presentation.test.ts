import fs from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
    instances: [] as any[],
    construct: undefined as undefined | (() => void),
    focus: vi.fn(),
    sent: vi.fn(),
    stat: { state: "viewing", position: 3, slides: 3 } as any,
    info: { titles: ["a", "b", "c"], notes: ["x", "y", "z"] } as any,
    infoError: undefined as any,
    startGate: undefined as undefined | Promise<void>,
    stopGate: undefined as undefined | Promise<void>,
    openError: undefined as any,
    outputs: [] as { id: string; onTop: boolean; bounds: any }[],
    mainBounds: { x: 100, y: 100, width: 1200, height: 800 } as any,
    updateValue: vi.fn(),
    displayDevice: "\\\\.\\DISPLAY3" as string | null,
    previousDisplay: null as string | null,
    stopKeepsShowing: false,
    statePath: "/tmp/freeshow-ppt-display-test.json",
    closeDeck: vi.fn(async () => {}),
    copies: [] as string[],
    winCreated: 0,
    platform: "win32",
    openGate: undefined as undefined | Promise<void>,
    cleanup: vi.fn(async () => {}),
    cleanupImages: vi.fn(async () => {}),
    exported: [] as number[],
    pictures: false,
    prepare: false,
    exportGate: undefined as undefined | Promise<void>,
    exporting: false,
    expectedDeck: null as any,
    place: false,
    placeError: undefined as any
}))

vi.mock("slideshow", () => ({
    default: class {
        connector = { c: { stdin: { setEncoding: vi.fn() }, stdout: { setEncoding: vi.fn() } } }
        next = vi.fn(async () => {})
        prev = vi.fn(async () => {})
        boot = vi.fn(async () => {})
        open = vi.fn(async () => {
            await h.openGate
            if (h.openError) throw h.openError
        })
        close = vi.fn(async () => {})
        start = vi.fn(async () => {
            await h.startGate
        })
        stop = vi.fn(async () => {
            await h.stopGate
            // a stopped show is not viewing any more
            if (!h.stopKeepsShowing) h.stat = { ...h.stat, state: "editing" }
        })
        end = vi.fn()
        displayFor = vi.fn(async () => h.displayDevice)
        // only the picture tests have a connector that exports (it asks stat first, which other tests count)
        exportSlide = h.pictures
            ? vi.fn(async (index: number) => {
                  await h.exportGate
                  h.exported.push(index)
              })
            : undefined
        // only the macOS connector prepares the pictures during boot (PowerPoint's PDF export, never page rendering)
        prepareSlideImages = h.prepare ? vi.fn(async () => {}) : undefined
        // only the macOS connector places the show after it started
        placeShow = h.place
            ? vi.fn(async () => {
                  if (h.placeError) throw h.placeError
              })
            : undefined
        isExporting = () => h.exporting
        // like the registry: it returns the value it had and now holds the projector
        setDisplay = vi.fn(async () => {
            const before = h.previousDisplay
            h.previousDisplay = h.displayDevice
            return before
        })
        restoreDisplay = vi.fn(async () => {})
        dispose = vi.fn(async () => {})
        stat = vi.fn(async () => h.stat)
        info = vi.fn(async () => {
            if (h.infoError) throw h.infoError
            return h.info
        })
        constructor() {
            h.construct?.()
            h.instances.push(this)
        }
    }
}))
vi.mock("../..", () => ({ getMainWindow: () => ({ focus: h.focus }), isProd: true }))
vi.mock("../../IPC/main", () => ({ sendToMain: (...args: any[]) => h.sent(...args) }))
vi.mock("./macPowerPoint", async () => {
    const { default: Slideshow } = await import("slideshow")
    return {
        MacPowerPoint: class {
            constructor() {
                return new (Slideshow as any)()
            }
        }
    }
})
vi.mock("./winPowerPoint", async () => {
    const { default: Slideshow } = await import("slideshow")
    return {
        WinPowerPoint: class {
            constructor() {
                h.winCreated++
                return new (Slideshow as any)()
            }
        }
    }
})
vi.mock("./deckCopy", () => ({
    cleanupSlideImages: (...args: any[]) => h.cleanupImages(...args),
    getSlideImageFolder: (token: string) => `/tmp/freeshow-ppt/images-${token}`,
    createDeckCopy: async (original: string, token: string) => {
        h.copies.push(original)
        return `/tmp/freeshow-ppt/${original.replace(/\.pptx$/, "")} (FreeShow ${token}).pptx`
    },
    cleanupDeckCopies: (...args: any[]) => h.cleanup(...args)
}))
vi.mock("./deckInfo", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./deckInfo")>()),
    readDeckInfo: async () => h.expectedDeck
}))
vi.mock("./closeDeck", () => ({ closeDeck: (...args: any[]) => h.closeDeck(...args) }))
vi.mock("../OutputHelper", () => ({
    OutputHelper: {
        getAllOutputs: () =>
            h.outputs.map((output) => ({
                id: output.id,
                window: { isAlwaysOnTop: () => output.onTop, getBounds: () => output.bounds, isDestroyed: () => false }
            }))
    }
}))
vi.mock("../helpers/OutputValues", () => ({ OutputValues: { updateValue: (...args: any[]) => h.updateValue(...args) } }))
// three displays in a row: operator (1), OBS (2), projector (3)
vi.mock("./projectorElectron", () => ({
    getDisplayStatePath: () => h.statePath,
    getProjectorDeps: () => ({
        getDisplayMatching: (rect: any) => {
            const id = Math.min(3, Math.floor((rect.x + rect.width / 2) / 1920) + 1)
            return { id, bounds: { x: (id - 1) * 1920, y: 0, width: 1920, height: 1080 } }
        },
        dipToScreenRect: (rect: any) => rect,
        outputs: h.outputs.map((output) => ({ id: output.id, window: { getBounds: () => output.bounds } })),
        mainBounds: h.mainBounds
    })
}))

// a module of a test must not keep polling into the next test: it is ended after each test
let stateCounter = 0
let previousModule: typeof import("./presentation") | null = null
afterEach(async () => {
    vi.useRealTimers()
    await previousModule?.shutdownPresentation(true).catch(() => {})
    previousModule = null
})
async function load() {
    vi.resetModules()
    previousModule = await import("./presentation")
    return previousModule
}

beforeEach(() => {
    h.platform = "win32"
    h.place = false
    h.placeError = undefined
    h.openGate = undefined
    vi.spyOn(process, "platform", "get").mockImplementation(() => h.platform as NodeJS.Platform)
    h.instances.length = 0
    h.construct = undefined
    h.focus.mockReset()
    h.sent.mockReset()
    h.infoError = undefined
    h.startGate = undefined
    h.stopGate = undefined
    h.openError = undefined
    h.outputs = [{ id: "out1", onTop: true, bounds: { x: 3840, y: 0, width: 1920, height: 1080 } }]
    h.mainBounds = { x: 100, y: 100, width: 1200, height: 800 }
    h.updateValue.mockClear()
    h.displayDevice = "\\\\.\\DISPLAY3"
    h.previousDisplay = null
    h.stopKeepsShowing = false
    // a file of its own per test: a write of an earlier test can still be on its way
    h.statePath = `/tmp/freeshow-ppt-display-test-${process.pid}-${(stateCounter += 1)}.json`
    fs.rmSync(h.statePath, { force: true })
    h.closeDeck.mockClear()
    h.copies.length = 0
    h.winCreated = 0
    h.cleanup.mockClear()
    h.cleanupImages.mockClear()
    h.exported = []
    h.pictures = false
    h.prepare = false
    h.exportGate = undefined
    h.exporting = false
    h.expectedDeck = null
    h.stat = { state: "viewing", position: 3, slides: 3 }
    h.info = { titles: ["a", "b", "c"], notes: ["x", "y", "z"] }
})

describe("presentation control", () => {
    it("still advances on the last slide so click animations can play", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        await presentationControl({ action: "next", token: "t1" })

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
    })

    it("debounces rapid next calls", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        await presentationControl({ action: "next", token: "t1" })
        await presentationControl({ action: "next", token: "t1" })

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
    })

    it("steps once when two next calls arrive before the first finishes", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        let release = () => {}
        h.instances[0].next.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)))

        const first = presentationControl({ action: "next", token: "t1" })
        const second = presentationControl({ action: "next", token: "t1" })
        await vi.waitFor(() => expect(h.instances[0].next).toHaveBeenCalled())
        release()
        await Promise.all([first, second])

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
    })

    it("sends an empty state when the slideshow is stopped", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        h.sent.mockClear()

        await presentationControl({ action: "stop" })

        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true))
        await presentationControl({ action: "next", token: "t1" })
        expect(h.instances[0].next).not.toHaveBeenCalled()
    })

    it("sends an empty state when the app could not be created", async () => {
        const { startSlideshow } = await load()
        h.construct = () => {
            throw new Error("boom")
        }
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)
    })

    it("sends titles and notes as arrays even when the app reports none", async () => {
        h.info = undefined
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        const call = h.sent.mock.calls.find((c) => c[1]?.id === "deck.pptx")
        expect(call?.[1].info).toEqual({ titles: [], notes: [] })
    })
})

describe("state updates", () => {
    const states = () => h.sent.mock.calls.filter((c) => c[1]?.id === "deck.pptx").map((c) => c[1])

    it("goes live and keeps polling when info() fails on broken connector JSON", async () => {
        vi.useFakeTimers()
        try {
            h.infoError = "Invalid response type from connector: SyntaxError: Unexpected token"
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

            expect(states().length).toBeGreaterThanOrEqual(1)
            expect(states()[0]).toMatchObject({ stat: { position: 3, slides: 3 }, info: { titles: [], notes: [] } })

            await vi.advanceTimersByTimeAsync(5000)
            expect(h.instances[0].stat).toHaveBeenCalledTimes(2)
        } finally {
            vi.useRealTimers()
        }
    })

    for (const platform of ["darwin"]) {
        it(`${platform}: after a step into a fade it asks again every 150 ms and publishes the new slide as soon as the position is not 0`, async () => {
            vi.useFakeTimers()
            try {
                h.platform = platform
                h.stat = { state: "viewing", position: 2, slides: 4 }
                const { startSlideshow, presentationControl } = await load()
                await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
                const stat = h.instances[0].stat
                let reads = 0
                stat.mockImplementation(async () => ({ state: "viewing", slides: 4, position: ++reads <= 4 ? 0 : 3 }))
                h.sent.mockClear()

                await presentationControl({ action: "next", token: "t1" })
                await vi.advanceTimersByTimeAsync(100)
                // still inside the fade: nothing stale is published
                expect(states()).toEqual([])
                await vi.advanceTimersByTimeAsync(700)

                expect(reads).toBe(5)
                expect(states()[0]).toMatchObject({ stat: { position: 3, transitioning: false } })
                // the normal 5 s cadence resumes after the publish
                await vi.advanceTimersByTimeAsync(3500)
                expect(reads).toBe(5)
                await vi.advanceTimersByTimeAsync(2500)
                expect(reads).toBe(6)
            } finally {
                vi.useRealTimers()
            }
        })
    }

    for (const platform of ["darwin"]) {
        it(`${platform}: a Next pressed late in a fade, while the re-poll waits, is held until the position is stable (not swallowed)`, async () => {
            vi.useFakeTimers()
            try {
                h.platform = platform
                h.stat = { state: "viewing", position: 2, slides: 4 }
                const { startSlideshow, presentationControl } = await load()
                await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
                const show = h.instances[0]
                // the fade after the first step lasts 2.4 s
                const start = Date.now()
                show.stat.mockImplementation(async () => ({ state: "viewing", slides: 4, position: Date.now() - start < 2400 ? 0 : 3 }))
                h.sent.mockClear()

                await presentationControl({ action: "next", token: "t1" })
                expect(show.next).toHaveBeenCalledTimes(1)

                // 2.1 s in, still inside the fade: the position 0 the re-poll read is what the guard sees, so this press waits
                await vi.advanceTimersByTimeAsync(2100)
                expect(states()).toEqual([])
                const second = presentationControl({ action: "next", token: "t1" })
                await vi.advanceTimersByTimeAsync(100)
                expect(show.next).toHaveBeenCalledTimes(1)

                await vi.advanceTimersByTimeAsync(600)
                await second
                expect(show.next).toHaveBeenCalledTimes(2)
            } finally {
                vi.useRealTimers()
            }
        })
    }

    it("stops asking after 2.5 s when the position stays 0, publishes what it has and goes back to the normal cadence", async () => {
        vi.useFakeTimers()
        try {
            // Mac only: Windows keeps the v1.16.1 timing (see "Windows keeps the v1.16.1 timing")
            h.platform = "darwin"
            h.stat = { state: "viewing", position: 2, slides: 4 }
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            const stat = h.instances[0].stat
            let reads = 0
            stat.mockImplementation(async () => ({ state: "viewing", slides: 4, position: (reads++, 0) }))
            h.sent.mockClear()

            await presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(2800)

            expect(reads).toBeGreaterThanOrEqual(15)
            expect(reads).toBeLessThanOrEqual(19)
            expect(states()[0]).toMatchObject({ stat: { position: 2, transitioning: true } })
            const done = reads
            await vi.advanceTimersByTimeAsync(1000)
            expect(reads).toBe(done)
        } finally {
            vi.useRealTimers()
        }
    })

    it("never starts a new stat once the 2.5 s fade budget has passed, measured by the clock", async () => {
        vi.useFakeTimers()
        try {
            // Mac only: Windows keeps the v1.16.1 timing (see "Windows keeps the v1.16.1 timing")
            h.platform = "darwin"
            h.stat = { state: "viewing", position: 2, slides: 4 }
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            const starts: number[] = []
            let begin = 0
            // the fade begins with the step; the pause that ends past the 2.5 s deadline must not be followed by another stat
            h.instances[0].next.mockImplementation(async () => void (begin = Date.now()))
            h.instances[0].stat.mockImplementation(async () => {
                if (!begin) return { state: "viewing", slides: 4, position: 2 }
                starts.push(Date.now())
                return { state: "viewing", slides: 4, position: 0 }
            })
            await presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(4000)

            expect(starts.length).toBeGreaterThan(2)
            expect(starts.filter((at) => at - begin >= 2500)).toEqual([])
        } finally {
            vi.useRealTimers()
        }
    })

    it("a poll that is not after a step does not wait for a transition", async () => {
        vi.useFakeTimers()
        try {
            h.stat = { state: "viewing", position: 2, slides: 4 }
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            const stat = h.instances[0].stat
            stat.mockClear()
            stat.mockResolvedValue({ state: "viewing", slides: 4, position: 0 })

            await vi.advanceTimersByTimeAsync(5000)
            expect(stat).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it("clears the state when stat() fails and keeps polling, but a show that comes back is stopped, not made live", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const stat = h.instances[0].stat
            stat.mockRejectedValue("still no active presentation")
            h.sent.mockClear()

            // the poll fails, the reconnect (about 5 s) cannot confirm the show: it is treated as ended
            await vi.advanceTimersByTimeAsync(5000)
            await vi.advanceTimersByTimeAsync(7000)
            expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)
            expect(states()).toEqual([])

            stat.mockResolvedValue({ state: "viewing", position: 2, slides: 3 })
            await vi.advanceTimersByTimeAsync(6000)
            expect(states()).toEqual([])
            expect(h.instances[0].stop).toHaveBeenCalled()
        } finally {
            vi.useRealTimers()
        }
    })

    it("keeps the last good titles and notes when a later info() fails", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            h.infoError = "Invalid response type from connector"
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)

            expect(states()[0]).toMatchObject({ info: { titles: ["a", "b", "c"], notes: ["x", "y", "z"] } })
        } finally {
            vi.useRealTimers()
        }
    })

    it("drops a poll that was still running when the slideshow stopped", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            let release: (value: any) => void = () => {}
            let calls = 0
            // the first stat (the poll) hangs, the checks after Stop answer
            h.instances[0].stat.mockImplementation(() => (calls++ === 0 ? new Promise((resolve) => (release = resolve)) : Promise.resolve({ state: "editing", position: 1, slides: 3 })))
            await vi.advanceTimersByTimeAsync(5000)
            h.sent.mockClear()

            await presentationControl({ action: "stop" })
            await vi.advanceTimersByTimeAsync(10)
            release({ state: "viewing", position: 1, slides: 3 })
            await vi.advanceTimersByTimeAsync(10)

            // the old poll's viewing state never arrives (an editing state of the poll after the stop is fine)
            expect(states().filter((state) => state.stat?.state === "viewing")).toEqual([])
            expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("launch token and queued actions", () => {
    it("tags every state, including the cleared one, with the launch token", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await presentationControl({ action: "stop" })
        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true))

        const states = h.sent.mock.calls.filter((c) => c[1] && "token" in c[1]).map((c) => c[1])
        expect(states.length).toBeGreaterThan(1)
        expect(states.every((state) => state.token === "t1")).toBe(true)
    })

    it("runs a stop that arrives while starting right after the start finishes", async () => {
        const { startSlideshow, presentationControl } = await load()
        let release = () => {}
        h.startGate = new Promise<void>((resolve) => (release = resolve))
        const starting = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await vi.waitFor(() => expect(h.instances).toHaveLength(1))
        await vi.waitFor(() => expect(h.instances[0].start).toHaveBeenCalled())

        await presentationControl({ action: "stop" })
        expect(h.instances[0].stop).not.toHaveBeenCalled()
        release()
        await starting

        await vi.waitFor(() => expect(h.instances[0].stop).toHaveBeenCalled())
        h.startGate = undefined
    })

    it("runs the latest start that arrives while starting, with its own token", async () => {
        const { startSlideshow } = await load()
        let release = () => {}
        h.startGate = new Promise<void>((resolve) => (release = resolve))
        const first = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await vi.waitFor(() => expect(h.instances).toHaveLength(1))
        void startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t2" })
        h.startGate = undefined
        release()
        await first

        await vi.waitFor(() => expect(h.instances).toHaveLength(2))
        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1]?.token === "t2" && c[1]?.id === "deck.pptx")).toBe(true))
    })
})

describe("queued actions and stalled polls", () => {
    it("runs a queued stop as soon as start() resolves, without waiting for a poll", async () => {
        const { startSlideshow, presentationControl } = await load()
        let release = () => {}
        h.startGate = new Promise<void>((resolve) => (release = resolve))
        const starting = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await vi.waitFor(() => expect(h.instances).toHaveLength(1))
        await vi.waitFor(() => expect(h.instances[0].start).toHaveBeenCalled())
        // a poll that never answers would block the old order
        h.instances[0].stat.mockImplementation(() => new Promise(() => {}))

        await presentationControl({ action: "stop" })
        release()
        await starting

        await vi.waitFor(() => expect(h.instances[0].stop).toHaveBeenCalled())
        // the old deck is not polled before the stop (the stat after it only confirms the show is gone)
        const stat = h.instances[0].stat
        expect(stat.mock.calls.length === 0 || h.instances[0].stop.mock.invocationCallOrder[0] < stat.mock.invocationCallOrder[0]).toBe(true)
    })

    it("times out a stalled poll, clears the state and keeps polling", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            h.instances[0].stat.mockImplementation(() => new Promise(() => {}))
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            // the stalled poll times out after 4 s, then the reconnect tries for about 5 s before the deck counts as ended
            await vi.advanceTimersByTimeAsync(20000)
            expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)

            await vi.advanceTimersByTimeAsync(10000)
            expect(h.instances[0].stat.mock.calls.length).toBeGreaterThanOrEqual(3)
        } finally {
            vi.useRealTimers()
        }
    })

    it("queues a start that arrives while the old deck is closing", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        let release = () => {}
        h.stopGate = new Promise<void>((resolve) => (release = resolve))

        await presentationControl({ action: "stop" })
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t2" })
        expect(h.instances).toHaveLength(1)

        release()
        await vi.waitFor(() => expect(h.instances).toHaveLength(2))
        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1]?.token === "t2" && c[1]?.id === "deck.pptx")).toBe(true))
    })

    it("drops a queued start when a stop follows it during closing", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        let release = () => {}
        h.stopGate = new Promise<void>((resolve) => (release = resolve))

        await presentationControl({ action: "stop" })
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t2" })
        await presentationControl({ action: "stop" })
        release()
        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true))
        expect(h.instances).toHaveLength(1)
    })
})

describe("opening decks", () => {
    it("does not start or go live when the deck cannot be opened", async () => {
        const { startSlideshow } = await load()
        h.openError = "Presentation already loaded"
        await startSlideshow({ path: "deckB.pptx", program: "PowerPoint", token: "t1" })

        expect(h.instances[0].start).not.toHaveBeenCalled()
        expect(h.sent.mock.calls.some((c) => c[0] === "ALERT")).toBe(true)
        expect(h.sent.mock.calls.some((c) => c[1]?.id === "deckB.pptx")).toBe(false)
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
    })

    it("closes the loaded copy (package close off macOS) and opens a new copy of the new deck", async () => {
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deckA.pptx", program: "PowerPoint", token: "t1" })
        await startSlideshow({ path: "deckB.pptx", program: "PowerPoint", token: "t2" })

        expect(h.instances).toHaveLength(2)
        expect(h.instances[1].close).toHaveBeenCalledTimes(1)
        expect(h.instances[1].open).toHaveBeenCalledWith("/tmp/freeshow-ppt/deckB (FreeShow t2).pptx")
        expect(h.instances[1].start).toHaveBeenCalled()
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t2" && c[1]?.id === "deckB.pptx")).toBe(true)
    })

    it("closes the loaded copy with the non-saving macOS close", async () => {
        h.platform = "darwin"
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deckA.pptx", program: "PowerPoint", token: "t1" })
            await startSlideshow({ path: "deckB.pptx", program: "PowerPoint", token: "t2" })

            expect(h.closeDeck).toHaveBeenCalledWith("powerpoint", "/tmp/freeshow-ppt/deckA (FreeShow t1).pptx")
            expect(h.instances[1].close).not.toHaveBeenCalled()
        } finally {
            h.platform = "win32"
        }
    })

    it("still closes the loaded copy when B is launched after Stop", async () => {
        h.platform = "darwin"
        try {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deckA.pptx", program: "PowerPoint", token: "t1" })
            await presentationControl({ action: "stop" })
            await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true))

            await startSlideshow({ path: "deckB.pptx", program: "PowerPoint", token: "t2" })

            expect(h.closeDeck).toHaveBeenCalledWith("powerpoint", "/tmp/freeshow-ppt/deckA (FreeShow t1).pptx")
        } finally {
            h.platform = "win32"
        }
    })

    it("uses our own connector on Windows", async () => {
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        expect(h.winCreated).toBe(1)
    })

    it("does not start Keynote: alert, cleared state, no connector", async () => {
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.key", program: "Keynote", token: "t1" })
        await startSlideshow({ path: "deck.pptx", program: "Keynote", token: "t2" })

        expect(h.instances).toHaveLength(0)
        expect(h.sent.mock.calls.filter((c) => c[0] === "ALERT" && String(c[1]).includes("Keynote isn't supported in Controller mode")).length).toBe(2)
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
    })

    it("does not start the deck when a stop arrives while it is opening, and closes the copy", async () => {
        const { startSlideshow, presentationControl } = await load()
        let release = () => {}
        h.openGate = new Promise<void>((resolve) => (release = resolve))
        const starting = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await vi.waitFor(() => expect(h.instances).toHaveLength(1))
        await vi.waitFor(() => expect(h.instances[0].open).toHaveBeenCalled())

        await presentationControl({ action: "stop" })
        release()
        await starting

        expect(h.instances[0].start).not.toHaveBeenCalled()
        expect(h.instances[0].close).toHaveBeenCalledWith("/tmp/freeshow-ppt/deck (FreeShow t1).pptx")
        expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx")).toBe(false)
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
    })

    it("closes the copy with the macOS close when a stop arrives while it is opening", async () => {
        h.platform = "darwin"
        const { startSlideshow, presentationControl } = await load()
        let release = () => {}
        h.openGate = new Promise<void>((resolve) => (release = resolve))
        const starting = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await vi.waitFor(() => expect(h.instances[0]?.open).toHaveBeenCalled())

        await presentationControl({ action: "stop" })
        release()
        await starting

        expect(h.instances[0].start).not.toHaveBeenCalled()
        expect(h.closeDeck).toHaveBeenCalledWith("powerpoint", "/tmp/freeshow-ppt/deck (FreeShow t1).pptx")
    })

    it("asks stat again before judging a deck that is still loading", async () => {
        h.expectedDeck = { slides: 3, titles: [] }
        const { startSlideshow } = await load()
        let calls = 0
        h.construct = () => {}
        const original = h.stat
        h.stat = { state: "viewing", position: 1, slides: 0 }
        setTimeout(() => (h.stat = original), 200)
        void calls
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        // the first answers had no slides yet: the deck was not stopped
        expect(h.instances[0].stop).not.toHaveBeenCalled()
        expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx")).toBe(true)
    })

    it("opens a managed copy and never the original path", async () => {
        const { startSlideshow } = await load()
        await startSlideshow({ path: "/home/me/Deck.pptx", program: "PowerPoint", token: "t1" })

        expect(h.copies).toEqual(["/home/me/Deck.pptx"])
        const opened = h.instances[0].open.mock.calls.map((c: any[]) => c[0])
        expect(opened).toEqual(["/tmp/freeshow-ppt//home/me/Deck (FreeShow t1).pptx"])
        expect(opened).not.toContain("/home/me/Deck.pptx")
        // old copies go, the loaded one stays
        expect(h.cleanup).toHaveBeenCalledWith("/tmp/freeshow-ppt//home/me/Deck (FreeShow t1).pptx")
    })

    it("goes live when the running deck matches the file", async () => {
        h.expectedDeck = { slides: 3, titles: ["a", "b", "c"] }
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx" && c[1]?.stat)).toBe(true)
    })

    it("alerts, stops and clears when the running deck is another presentation", async () => {
        h.expectedDeck = { slides: 7, titles: ["x"] }
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("different presentation"))).toBe(true)
        expect(h.instances[0].stop).toHaveBeenCalled()
        expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx")).toBe(false)
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
    })
})

describe("app quit", () => {
    it("disposes the connector once, is safe before any deck and when called twice", async () => {
        const { startSlideshow, shutdownPresentation } = await load()
        await shutdownPresentation()
        await shutdownPresentation(true)

        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await shutdownPresentation(true)
        await shutdownPresentation(true)

        expect(h.instances[0].dispose).toHaveBeenCalledTimes(1)
        expect(h.instances[0].dispose).toHaveBeenCalledWith(true)
        expect(h.cleanup).not.toHaveBeenCalledWith(expect.stringContaining("freeshow-ppt/x"))
    })

    it("closes only our own copy on quit, never the user's presentations", async () => {
        const { startSlideshow, shutdownPresentation } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await shutdownPresentation()

        expect(h.instances[0].close.mock.calls.every((call: string[]) => call[0] === "/tmp/freeshow-ppt/deck (FreeShow t1).pptx")).toBe(true)
    })
})

describe("projector placement", () => {
    const aot = (value: boolean) => h.updateValue.mock.calls.filter((c) => c[0].key === "alwaysOnTop" && c[0].value === value).map((c) => c[0].id)

    it("puts PowerPoint on the output's display and takes FreeShow's output off always on top, then restores both when stopped", async () => {
        h.previousDisplay = "\\\\.\\DISPLAY1"
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        expect(h.instances[0].displayFor).toHaveBeenCalledWith({ x: 3840, y: 0, width: 1920, height: 1080 })
        expect(h.instances[0].setDisplay).toHaveBeenCalledWith("\\\\.\\DISPLAY3")
        expect(aot(false)).toEqual(["out1"])
        // the show starts only after the screen is set
        expect(h.instances[0].setDisplay.mock.invocationCallOrder[0]).toBeLessThan(h.instances[0].start.mock.invocationCallOrder[0])

        await presentationControl({ action: "stop" })
        await vi.waitFor(() => expect(h.instances[0].restoreDisplay).toHaveBeenCalledWith("\\\\.\\DISPLAY1"))
        expect(aot(true)).toEqual(["out1"])
    })

    it("only changes outputs that are on the projector's display", async () => {
        h.outputs = [
            { id: "projector", onTop: true, bounds: { x: 3840, y: 0, width: 1920, height: 1080 } },
            { id: "obs", onTop: true, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } }
        ]
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "projector" })

        expect(aot(false)).toEqual(["projector"])
    })

    it("restores the screen and the output when the show ends by itself", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            expect(aot(true)).toEqual([])

            h.stat = { state: "editing", position: 1, slides: 3 }
            await vi.advanceTimersByTimeAsync(5000)

            expect(h.instances[0].restoreDisplay).toHaveBeenCalledTimes(1)
            expect(aot(true)).toEqual(["out1"])
        } finally {
            vi.useRealTimers()
        }
    })

    it("restores them when the app quits, once", async () => {
        const { startSlideshow, shutdownPresentation } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        await shutdownPresentation()
        await shutdownPresentation()

        expect(h.instances[0].restoreDisplay).toHaveBeenCalledTimes(1)
        expect(aot(true)).toEqual(["out1"])
    })

    describe("macOS", () => {
        beforeEach(() => {
            h.platform = "darwin"
            h.place = true
        })

        it("starts the show, moves it to the output's display bounds, hands the output off and restores it on stop", async () => {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            const show = h.instances[0]
            expect(show.placeShow).toHaveBeenCalledWith({ x: 3840, y: 0, width: 1920, height: 1080 })
            // moved after it started, and there is no display registry to change
            expect(show.start.mock.invocationCallOrder[0]).toBeLessThan(show.placeShow.mock.invocationCallOrder[0])
            expect(show.setDisplay).not.toHaveBeenCalled()
            expect(show.displayFor).not.toHaveBeenCalled()
            // the output is behind PowerPoint before the show starts
            expect(aot(false)).toEqual(["out1"])
            expect(h.updateValue.mock.invocationCallOrder[0]).toBeLessThan(show.start.mock.invocationCallOrder[0])
            const { isOutputHandedOff } = await import("../helpers/OutputHandoff")
            expect(isOutputHandedOff("out1")).toBe(true)

            await presentationControl({ action: "stop" })
            await vi.waitFor(() => expect(aot(true)).toEqual(["out1"]))
            expect(show.restoreDisplay).not.toHaveBeenCalled()
            expect(isOutputHandedOff("out1")).toBe(false)
        })

        it("restores the output when the show ends by itself", async () => {
            vi.useFakeTimers()
            try {
                const { startSlideshow } = await load()
                await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
                expect(aot(true)).toEqual([])

                h.stat = { state: "editing", position: 1, slides: 3 }
                await vi.advanceTimersByTimeAsync(5000)

                expect(aot(true)).toEqual(["out1"])
            } finally {
                vi.useRealTimers()
            }
        })

        it("alerts and does not start when the output is on the operator's display (two displays)", async () => {
            h.outputs = [{ id: "out1", onTop: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }]
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            expect(h.instances[0].start).not.toHaveBeenCalled()
            expect(h.instances[0].placeShow).not.toHaveBeenCalled()
            expect(h.sent.mock.calls.some((c) => c[0] === "ALERT")).toBe(true)
        })

        it("runs on the primary display with an alert when there is no output window", async () => {
            h.outputs = []
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

            expect(h.instances[0].start).toHaveBeenCalled()
            expect(h.instances[0].placeShow).not.toHaveBeenCalled()
            expect(h.sent.mock.calls.some((c) => c[0] === "ALERT")).toBe(true)
        })

        it("stops the show and gives the output back when it cannot be moved", async () => {
            h.placeError = "Slideshow not playing"
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            expect(h.instances[0].stop).toHaveBeenCalled()
            expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("moved"))).toBe(true)
            expect(aot(true)).toEqual(["out1"])
        })

        it("checks that the show stopped after a failed move, stops once more if it did not, and tells the operator before FreeShow comes back", async () => {
            h.placeError = "Slideshow not playing"
            h.stopKeepsShowing = true
            h.stat = { state: "viewing", position: 1, slides: 3 }
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            const show = h.instances[0]
            expect(show.stop).toHaveBeenCalledTimes(2)
            const alertIndex = h.sent.mock.calls.findIndex((c) => c[0] === "ALERT" && c[1] === "PowerPoint may still be showing; press Esc on the Mac")
            expect(alertIndex).toBeGreaterThanOrEqual(0)
            const back = h.updateValue.mock.calls.findIndex((c) => c[0].key === "alwaysOnTop" && c[0].value === true)
            expect(h.sent.mock.invocationCallOrder[alertIndex]).toBeLessThan(h.updateValue.mock.invocationCallOrder[back])
            expect(aot(true)).toEqual(["out1"])
        })

        it("does not alert or stop twice when the first stop worked", async () => {
            h.placeError = "Slideshow not playing"
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            expect(h.instances[0].stop).toHaveBeenCalledTimes(1)
            expect(h.sent.mock.calls.some((c) => String(c[1]).includes("may still be showing"))).toBe(false)
        })
    })

    it("does not start when the output's display cannot be determined", async () => {
        h.displayDevice = null
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        expect(h.instances[0].start).not.toHaveBeenCalled()
        expect(h.instances[0].setDisplay).not.toHaveBeenCalled()
        expect(aot(false)).toEqual([])
        expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("could not be determined"))).toBe(true)
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
    })

    it("never puts PowerPoint on the operator's display", async () => {
        h.outputs = [{ id: "out1", onTop: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }]
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        expect(h.instances[0].start).not.toHaveBeenCalled()
        expect(h.instances[0].setDisplay).not.toHaveBeenCalled()
        expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("same screen"))).toBe(true)
    })

    it("restores nothing when the start failed before the screen was set", async () => {
        h.openError = "boom"
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        expect(h.instances[0].restoreDisplay).not.toHaveBeenCalled()
        expect(aot(true)).toEqual([])
    })
})

describe("outputs configured off", () => {
    it("every output on the projector display is enrolled, also one configured off, and goes back to its configured value", async () => {
        h.outputs = [
            { id: "out1", onTop: false, bounds: { x: 3840, y: 0, width: 1920, height: 1080 } },
            { id: "second", onTop: true, bounds: { x: 4000, y: 0, width: 800, height: 600 } }
        ]
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        const { isOutputHandedOff } = await import("../helpers/OutputHandoff")
        expect(isOutputHandedOff("out1")).toBe(true)
        expect(isOutputHandedOff("second")).toBe(true)
        // only the one that was on top is turned off, the other has nothing to turn off
        expect(h.updateValue.mock.calls.filter((c) => c[0].value === false).map((c) => c[0].id)).toEqual(["second"])

        await presentationControl({ action: "stop" })
        await vi.waitFor(() => expect(h.updateValue.mock.calls.filter((c) => c[0].value === true || c[0].id === "out1").length).toBeGreaterThan(0))
        // the output configured off comes back as off, the other one on
        const restored = Object.fromEntries(h.updateValue.mock.calls.slice(1).map((c) => [c[0].id, c[0].value]))
        expect(restored.out1).toBe(false)
        expect(restored.second).toBe(true)
        expect(isOutputHandedOff("out1")).toBe(false)
    })
})

describe("projector handoff", () => {
    const aot = (value: boolean) => h.updateValue.mock.calls.filter((c) => c[0].key === "alwaysOnTop" && c[0].value === value).map((c) => c[0].id)

    it("keeps the user's original screen setting across a restart and restores it when the last show ends", async () => {
        h.previousDisplay = "\\\\.\\DISPLAY1"
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(h.statePath, "utf8"))).toEqual({ original: "\\\\.\\DISPLAY1" }))

        // a restart while the first show runs: PowerPoint now holds the projector value, which must not become the "original"
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t2", outputId: "out1" })
        expect(h.instances[1].setDisplay).toHaveBeenCalled()
        expect(JSON.parse(fs.readFileSync(h.statePath, "utf8"))).toEqual({ original: "\\\\.\\DISPLAY1" })

        await presentationControl({ action: "stop" })
        await vi.waitFor(() => expect(h.instances[1].restoreDisplay).toHaveBeenCalledWith("\\\\.\\DISPLAY1"))
        await vi.waitFor(() => expect(fs.existsSync(h.statePath)).toBe(false))
    })

    it("a failed Stop does not put FreeShow back on top while the show is still there, alerts, and restores after about 3 s", async () => {
        vi.useFakeTimers()
        try {
            h.stopKeepsShowing = true
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            await presentationControl({ action: "stop" })
            await vi.advanceTimersByTimeAsync(1500)
            expect(aot(true)).toEqual([])
            expect(h.instances[0].stop.mock.calls.length).toBeGreaterThan(1)

            await vi.advanceTimersByTimeAsync(3500)
            expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("may still be on the projector"))).toBe(true)
            expect(aot(true)).toEqual(["out1"])
            expect(h.instances[0].restoreDisplay).toHaveBeenCalled()
        } finally {
            vi.useRealTimers()
        }
    })

    it("restores right away when the show is confirmed gone after Stop", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        await presentationControl({ action: "stop" })
        await vi.waitFor(() => expect(aot(true)).toEqual(["out1"]))
        expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("may still be on the projector"))).toBe(false)
    })

    it("reconnects when polls fail during a live deck and keeps controlling it", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            let calls = 0
            show.stat.mockImplementation(async () => {
                if (calls++ < 2) throw "connector stopped"
                return { state: "viewing", position: 2, slides: 3 }
            })
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            await vi.advanceTimersByTimeAsync(3000)

            expect(aot(true)).toEqual([])
            expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx" && c[1]?.stat?.state === "viewing")).toBe(true)
            expect(h.sent.mock.calls.some((c) => c[1]?.id === undefined && c[1]?.token === "t1")).toBe(false)
        } finally {
            vi.useRealTimers()
        }
    })

    it("treats the deck as ended and puts FreeShow back on top when the show cannot be confirmed within about 5 s", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            h.instances[0].stat.mockImplementation(async () => {
                throw "connector stopped"
            })
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            await vi.advanceTimersByTimeAsync(7000)

            expect(aot(true)).toEqual(["out1"])
            expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })

    it("on quit stops and closes our copy first, then restores the output and the screen, then ends the connector", async () => {
        const { startSlideshow, shutdownPresentation } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        const show = h.instances[0]

        await shutdownPresentation()

        const order = (fn: any) => fn.mock.invocationCallOrder[0]
        expect(show.stop).toHaveBeenCalled()
        expect(show.close).toHaveBeenCalledWith("/tmp/freeshow-ppt/deck (FreeShow t1).pptx")
        expect(order(show.stop)).toBeLessThan(order(show.close))
        expect(order(show.close)).toBeLessThan(order(show.restoreDisplay))
        expect(order(show.restoreDisplay)).toBeLessThan(order(show.dispose))
        expect(aot(true)).toEqual(["out1"])
    })
})

describe("slide pictures", () => {
    beforeEach(() => {
        h.pictures = true
    })

    const stateWithImages = () =>
        h.sent.mock.calls
            .map((c) => c[1])
            .filter((state) => state?.images)
            .map((state) => state.images)

    it("exports the first two slides during boot, before the show starts, and the others only after a quiet moment", async () => {
        vi.useFakeTimers()
        try {
            h.stat = { state: "viewing", position: 2, slides: 5 }
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            const show = h.instances[0]
            // slides 1 and 2 were exported before START
            expect(h.exported).toEqual([1, 2])
            expect(show.exportSlide.mock.invocationCallOrder[1]).toBeLessThan(show.start.mock.invocationCallOrder[0])

            // nothing more while the show has just started
            await vi.advanceTimersByTimeAsync(2000)
            expect(h.exported).toEqual([1, 2])

            // after 3 s without a step the others follow, the current slide (2) first in the order that is left
            await vi.advanceTimersByTimeAsync(4000)
            expect(h.exported.slice(0, 5)).toEqual([1, 2, 3, 4, 5])
            const images = stateWithImages()
            expect(images.some((entry) => entry.current === "/tmp/freeshow-ppt/images-t1/slide-2.png" && entry.next === "/tmp/freeshow-ppt/images-t1/slide-3.png")).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })

    it("a step holds the background exports back until 3 s later", async () => {
        vi.useFakeTimers()
        try {
            h.stat = { state: "viewing", position: 1, slides: 6 }
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            await vi.advanceTimersByTimeAsync(4000)
            const done = h.exported.length

            h.exported.length = 0
            await presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(2000)
            expect(h.exported.length).toBeLessThanOrEqual(done)
            const before = h.exported.length
            await vi.advanceTimersByTimeAsync(3000)
            expect(h.exported.length).toBeGreaterThanOrEqual(before)
        } finally {
            vi.useRealTimers()
        }
    })

    it("cleans the pictures up when the session ends and at the start of a launch", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        h.cleanupImages.mockClear()

        await presentationControl({ action: "stop" })
        await vi.waitFor(() => expect(h.cleanupImages).toHaveBeenCalled())
        const calls = h.exported.length
        await new Promise((resolve) => setTimeout(resolve, 30))
        expect(h.exported.length).toBe(calls)
    })

    it("publishes no picture for the end screen", async () => {
        h.stat = { state: "viewing", position: null, slides: 3 }
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        await new Promise((resolve) => setTimeout(resolve, 30))
        expect(stateWithImages().every((entry) => entry.current === null && entry.next === null)).toBe(true)
    })
})

describe("steps belong to their launch", () => {
    const aot = (value: boolean) => h.updateValue.mock.calls.filter((c) => c[0].key === "alwaysOnTop" && c[0].value === value).length

    it("a step with deck A's token while deck B boots does nothing: no connector call, no poll, no handoff or screen change", async () => {
        vi.useFakeTimers()
        try {
            h.pictures = true
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
            h.exportGate = new Promise<void>(() => {})
            void startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            await vi.advanceTimersByTimeAsync(10)

            h.stat = { state: "editing", position: 1, slides: 3 }
            h.updateValue.mockClear()
            h.sent.mockClear()
            h.instances.forEach((show) => {
                show.next.mockClear()
                show.prev.mockClear()
                show.stat.mockClear()
                show.restoreDisplay.mockClear()
            })

            await presentationControl({ action: "next", token: "tA" })
            await presentationControl({ action: "previous", token: "tA" })
            await vi.advanceTimersByTimeAsync(7000)

            for (const show of h.instances) {
                expect(show.next).not.toHaveBeenCalled()
                expect(show.prev).not.toHaveBeenCalled()
                expect(show.restoreDisplay).not.toHaveBeenCalled()
            }
            expect(h.instances[1].stat).not.toHaveBeenCalled()
            expect(aot(true)).toBe(0)
            expect(h.sent.mock.calls.some((c) => c[0] === "PRESENTATION_STATE")).toBe(false)
        } finally {
            vi.useRealTimers()
        }
    })

    it("a step with deck A's token after deck B is live does not advance B, a step with B's token does exactly once", async () => {
        // Stop of the old deck does not change the shared stat of the fake, so B's first poll sees a running show
        h.stopKeepsShowing = true
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
        await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
        const show = h.instances[1]

        await presentationControl({ action: "next", token: "tA" })
        await presentationControl({ action: "next" })
        expect(show.next).not.toHaveBeenCalled()
        expect(h.instances[0].next).not.toHaveBeenCalled()

        await presentationControl({ action: "next", token: "tB" })
        expect(show.next).toHaveBeenCalledTimes(1)
    })

    it("a stop for another launch does not touch the current one, a stop of the current one works", async () => {
        h.stopKeepsShowing = true
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
        await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
        const show = h.instances[1]
        show.stop.mockClear()

        await presentationControl({ action: "stop", token: "tA" })
        expect(show.stop).not.toHaveBeenCalled()

        await presentationControl({ action: "stop", token: "tB" })
        expect(show.stop).toHaveBeenCalledTimes(1)
    })

    it("a poll that an action of deck A started, and that resolves after deck B began, has no effect", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
            const showA = h.instances[0]
            let release: (value: any) => void = () => {}
            showA.stat.mockImplementation(() => new Promise((resolve) => (release = resolve)))

            // A's step schedules a poll for A, the poll starts and hangs on stat
            await presentationControl({ action: "next", token: "tA" })
            await vi.advanceTimersByTimeAsync(10)

            // deck B starts while that poll is still waiting
            h.exportGate = new Promise<void>(() => {})
            h.pictures = true
            void startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            await vi.advanceTimersByTimeAsync(10)
            h.sent.mockClear()
            h.updateValue.mockClear()
            h.instances.forEach((show) => show.restoreDisplay.mockClear())

            release({ state: "editing", position: 1, slides: 3 })
            await vi.advanceTimersByTimeAsync(100)

            expect(h.sent.mock.calls.some((c) => c[0] === "PRESENTATION_STATE")).toBe(false)
            expect(aot(true)).toBe(0)
            expect(h.instances.every((show) => show.restoreDisplay.mock.calls.length === 0)).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("Clear All with a queued launch", () => {
    it("deck A is closing, deck B is queued, Clear All stops B's launch: B never starts", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })

        // A is closing (its stop hangs), B is queued behind it
        let release = () => {}
        h.stopGate = new Promise<void>((resolve) => (release = resolve))
        await presentationControl({ action: "stop", token: "tA" })
        await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
        expect(h.instances).toHaveLength(1)

        // Clear All cancels the launch B (its token), while Electron still holds A's token
        await presentationControl({ action: "stop", token: "tB" })
        release()
        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1]?.token === "tA" && c[1]?.id === undefined)).toBe(true))
        await new Promise((resolve) => setTimeout(resolve, 30))

        expect(h.instances).toHaveLength(1)
        expect(h.copies).toEqual(["a.pptx"])
    })

    describe("deck A is booting", () => {
        // A waits for its copy to open, so a stop and a queued launch both arrive while it boots
        async function setup() {
            const module = await load()
            let release = () => {}
            h.openGate = new Promise<void>((resolve) => (release = resolve))
            const first = module.startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
            await vi.waitFor(() => expect(h.instances[0]?.open).toHaveBeenCalled())
            return { ...module, first, release: () => ((h.openGate = undefined), release()) }
        }

        it("(a) stop A, queue B, then Clear All with B's token: A never starts, its copy is closed, B never starts", async () => {
            const { startSlideshow, presentationControl, first, release } = await setup()
            await presentationControl({ action: "stop", token: "tA" })
            await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            await presentationControl({ action: "stop", token: "tB" })
            release()
            await first
            await new Promise((resolve) => setTimeout(resolve, 30))

            expect(h.instances[0].start).not.toHaveBeenCalled()
            expect(h.instances[0].close).toHaveBeenCalledWith("/tmp/freeshow-ppt/a (FreeShow tA).pptx")
            expect(h.instances).toHaveLength(1)
            expect(h.copies).toEqual(["a.pptx"])
            expect(h.sent.mock.calls.some((c) => c[1]?.token === "tA" && c[1]?.id === undefined)).toBe(true)
        })

        it("(b) stop A, queue B, no Clear: A never starts, then B starts", async () => {
            const { startSlideshow, presentationControl, first, release } = await setup()
            await presentationControl({ action: "stop", token: "tA" })
            await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            release()
            await first
            await vi.waitFor(() => expect(h.instances).toHaveLength(2))
            await vi.waitFor(() => expect(h.instances[1].start).toHaveBeenCalled())

            expect(h.instances[0].start).not.toHaveBeenCalled()
            expect(h.instances[0].close).toHaveBeenCalledWith("/tmp/freeshow-ppt/a (FreeShow tA).pptx")
        })

        it("(c) queue B with no stop: B replaces A as before", async () => {
            const { startSlideshow, first, release } = await setup()
            await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            release()
            await first
            await vi.waitFor(() => expect(h.instances).toHaveLength(2))
            await vi.waitFor(() => expect(h.instances[1].start).toHaveBeenCalled())

            expect(h.instances[0].start).not.toHaveBeenCalled()
        })

        it("a start queued while the old deck is CLOSING still runs after it", async () => {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
            let release = () => {}
            h.stopGate = new Promise<void>((resolve) => (release = resolve))
            await presentationControl({ action: "stop", token: "tA" })
            await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            release()
            await vi.waitFor(() => expect(h.instances).toHaveLength(2))
        })
    })

    it("a stop for a token that is neither current nor queued changes nothing", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
        h.instances[0].stop.mockClear()
        await presentationControl({ action: "stop", token: "other" })
        expect(h.instances[0].stop).not.toHaveBeenCalled()
    })
})

describe("polls belong to their launch", () => {
    it("the poll of the previous deck that fires during the boot of the next one changes nothing for the next one", async () => {
        vi.useFakeTimers()
        try {
            h.pictures = true
            const { startSlideshow } = await load()
            await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
            expect(h.updateValue.mock.calls.filter((c) => c[0].value === false).length).toBe(1)

            // deck B boots (its pre-start exports are held), deck A's poll is still scheduled
            h.exportGate = new Promise<void>(() => {})
            const second = startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
            await vi.advanceTimersByTimeAsync(10)
            h.stat = { state: "editing", position: 1, slides: 3 }
            h.updateValue.mockClear()
            h.instances.forEach((show) => show.restoreDisplay.mockClear())
            h.sent.mockClear()

            // A's poll would fire here: it reads "editing" from B's connector and used to release B's handoff and screen
            await vi.advanceTimersByTimeAsync(7000)

            expect(h.updateValue.mock.calls.some((c) => c[0].value === true)).toBe(false)
            expect(h.instances.every((show) => show.restoreDisplay.mock.calls.length === 0)).toBe(true)
            expect(h.sent.mock.calls.some((c) => c[1]?.token === "tA")).toBe(false)
            void second
        } finally {
            vi.useRealTimers()
        }
    })

    it("a poll scheduled by one launch does nothing once another launch began, and only the owner of the handoff can release it", async () => {
        h.stopKeepsShowing = true
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "a.pptx", program: "PowerPoint", token: "tA", outputId: "out1" })
        await startSlideshow({ path: "b.pptx", program: "PowerPoint", token: "tB", outputId: "out1" })
        h.stat = { state: "viewing", position: 1, slides: 3 }
        h.sent.mockClear()

        // a step of the new launch polls with the new launch's serial and publishes under its token
        await presentationControl({ action: "next", token: "tB" })
        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1]?.token === "tB" && c[1]?.id === "b.pptx")).toBe(true))
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "tA")).toBe(false)
    })
})

describe("a respawned connector", () => {
    it("that cannot reattach on its first try does not end a live session: the 5 s recovery window decides", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            let calls = 0
            show.stat.mockImplementation(async () => {
                // the new process cannot find our presentation yet (an error), then it can
                if (calls++ < 2) throw "Presentation not loaded"
                return { state: "viewing", position: 2, slides: 3 }
            })
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            await vi.advanceTimersByTimeAsync(4000)

            expect(h.sent.mock.calls.some((c) => c[1]?.id === undefined)).toBe(false)
            expect(h.updateValue.mock.calls.some((c) => c[0].value === true)).toBe(false)
            expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx" && c[1]?.stat?.state === "viewing")).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("macOS launch while the PDF renderer is busy", () => {
    it("starts the show at once without rendering any page, and the pictures follow after the renderer is free", async () => {
        vi.useFakeTimers()
        try {
            h.pictures = true
            h.prepare = true
            h.stat = { state: "viewing", position: 1, slides: 3 }
            // an import holds the renderer: every page waits
            let importDone = () => {}
            h.exportGate = new Promise<void>((resolve) => (importDone = resolve))
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            const show = h.instances[0]
            expect(show.prepareSlideImages).toHaveBeenCalledTimes(1)
            expect(show.start).toHaveBeenCalledTimes(1)
            // no page was asked for before START
            const beforeStart = show.exportSlide.mock.invocationCallOrder.filter((order: number) => order < show.start.mock.invocationCallOrder[0])
            expect(beforeStart).toEqual([])

            // the show goes on while the renderer is busy; the first page waits in the background
            await vi.advanceTimersByTimeAsync(6000)
            expect(h.exported).toEqual([])

            importDone()
            await vi.advanceTimersByTimeAsync(6000)
            expect(h.exported.slice(0, 3)).toEqual([1, 2, 3])
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("boot cancelled and slow exports", () => {
    it("a Clear during the boot exports starts no show: our copy is closed and the session goes idle", async () => {
        h.pictures = true
        const { startSlideshow, presentationControl } = await load()
        let release = () => {}
        h.exportGate = new Promise<void>((resolve) => (release = resolve))
        const starting = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        await vi.waitFor(() => expect(h.instances[0]?.exportSlide).toHaveBeenCalled())

        await presentationControl({ action: "stop" })
        release()
        await starting

        expect(h.instances[0].start).not.toHaveBeenCalled()
        expect(h.instances[0].close).toHaveBeenCalledWith("/tmp/freeshow-ppt/deck (FreeShow t1).pptx")
        expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx")).toBe(false)
        expect(h.sent.mock.calls.some((c) => c[1]?.token === "t1" && c[1]?.id === undefined)).toBe(true)
        // the output and the screen are given back
        expect(h.instances[0].restoreDisplay).toHaveBeenCalled()
    })

    it("a newer launch during the boot exports also ends this one without a show", async () => {
        h.pictures = true
        const { startSlideshow } = await load()
        let release = () => {}
        h.exportGate = new Promise<void>((resolve) => (release = resolve))
        const first = startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        await vi.waitFor(() => expect(h.instances[0]?.exportSlide).toHaveBeenCalled())
        void startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t2", outputId: "out1" })
        h.exportGate = undefined
        release()
        await first

        expect(h.instances[0].start).not.toHaveBeenCalled()
        await vi.waitFor(() => expect(h.instances).toHaveLength(2))
    })

    it("a stat that times out while a slide export runs is not taken for a dead connector", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            let calls = 0
            h.exporting = true
            show.stat.mockImplementation(async () => {
                if (calls++ === 0) throw "presentation app did not answer"
                return { state: "viewing", position: 2, slides: 3 }
            })
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            h.exporting = false
            await vi.advanceTimersByTimeAsync(2000)

            // no cleared state, no release of the projector: the poll just tried again and the show is still live
            expect(h.sent.mock.calls.some((c) => c[1]?.id === undefined)).toBe(false)
            expect(h.updateValue.mock.calls.some((c) => c[0].value === true)).toBe(false)
            expect(h.sent.mock.calls.some((c) => c[1]?.id === "deck.pptx" && c[1]?.stat?.state === "viewing")).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("one way sessions", () => {
    const aot = (value: boolean) => h.updateValue.mock.calls.filter((c) => c[0].key === "alwaysOnTop" && c[0].value === value).map((c) => c[0].id)
    const liveStates = () => h.sent.mock.calls.map((c) => c[1]).filter((state) => state?.id === "deck.pptx" && state?.stat?.state === "viewing")

    it("a session ended by the recovery timeout never goes live again: a later viewing poll gets Stop and no live state", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            let down = true
            show.stat.mockImplementation(async () => {
                if (down) throw "connector stopped"
                return { state: "viewing", position: 2, slides: 3 }
            })

            // the show cannot be confirmed: the session ends, FreeShow goes back on top
            await vi.advanceTimersByTimeAsync(5000)
            await vi.advanceTimersByTimeAsync(12000)
            expect(aot(true)).toEqual(["out1"])
            h.sent.mockClear()
            show.stop.mockClear()

            // the show is there again
            down = false
            await vi.advanceTimersByTimeAsync(6000)

            expect(liveStates()).toEqual([])
            expect(show.stop).toHaveBeenCalled()
            expect(show.close).toHaveBeenCalledWith("/tmp/freeshow-ppt/deck (FreeShow t1).pptx")
            // FreeShow stays on top
            expect(aot(false)).toEqual(["out1"].slice(0, 1))
        } finally {
            vi.useRealTimers()
        }
    })

    it("cleans up a stray show at most 3 times, then alerts once and stops polling", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            show.stat.mockResolvedValue({ state: "editing", position: 1, slides: 3 })
            await vi.advanceTimersByTimeAsync(5000)
            // PowerPoint keeps reporting viewing and does not obey Stop
            h.stopKeepsShowing = true
            show.stat.mockResolvedValue({ state: "viewing", position: 1, slides: 3 })
            show.stop.mockClear()
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(60000)

            expect(show.stop).toHaveBeenCalledTimes(3)
            const alerts = h.sent.mock.calls.filter((c) => c[0] === "ALERT" && String(c[1]).includes("still showing the old deck; close it on the PC"))
            expect(alerts).toHaveLength(1)
            // no more polling of that session
            const calls = show.stat.mock.calls.length
            await vi.advanceTimersByTimeAsync(30000)
            expect(show.stat.mock.calls.length).toBe(calls)
            expect(liveStates()).toEqual([])
        } finally {
            vi.useRealTimers()
        }
    })

    it("alerts when the connector dies during Stop, and FreeShow still goes back on top", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            h.instances[0].stop.mockRejectedValue("connector stopped")
            h.instances[0].stat.mockRejectedValue("connector stopped")

            await presentationControl({ action: "stop" })
            await vi.advanceTimersByTimeAsync(2000)

            expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("may still be on the projector; press Esc on the PC"))).toBe(true)
            expect(aot(true)).toEqual(["out1"])
        } finally {
            vi.useRealTimers()
        }
    })

    it("a show that ended by itself cannot become live again either", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            show.stat.mockResolvedValue({ state: "editing", position: 1, slides: 3 })
            await vi.advanceTimersByTimeAsync(5000)

            h.sent.mockClear()
            show.stat.mockResolvedValue({ state: "viewing", position: 1, slides: 3 })
            await vi.advanceTimersByTimeAsync(5000)

            expect(liveStates()).toEqual([])
            expect(show.stop).toHaveBeenCalled()
        } finally {
            vi.useRealTimers()
        }
    })

    it("a failed Stop restores FreeShow on top and alerts that PowerPoint may still be showing", async () => {
        vi.useFakeTimers()
        try {
            h.stopKeepsShowing = true
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

            await presentationControl({ action: "stop" })
            await vi.advanceTimersByTimeAsync(6000)

            expect(h.sent.mock.calls.some((c) => c[0] === "ALERT" && String(c[1]).includes("may still be on the projector; press Esc on the PC"))).toBe(true)
            expect(aot(true)).toEqual(["out1"])
        } finally {
            vi.useRealTimers()
        }
    })

    it("on quit Close is sent after Stop even when Stop hangs, and before the output and screen are restored", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow, shutdownPresentation } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            show.stop.mockImplementation(() => new Promise(() => {}))

            const done = shutdownPresentation()
            await vi.advanceTimersByTimeAsync(10000)
            await done

            const order = (fn: any) => fn.mock.invocationCallOrder[0]
            expect(show.close).toHaveBeenCalledWith("/tmp/freeshow-ppt/deck (FreeShow t1).pptx")
            expect(order(show.stop)).toBeLessThan(order(show.close))
            expect(order(show.close)).toBeLessThan(order(show.restoreDisplay))
            expect(order(show.restoreDisplay)).toBeLessThan(order(show.dispose))
            expect(aot(true)).toEqual(["out1"])
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("transitions and the end screen", () => {
    it("reads the end screen (position slides + 1, or State 5 reported as ended) as ended", async () => {
        const { normalizeStat } = await load()
        expect(normalizeStat({ state: "viewing", position: 4, slides: 3 })).toMatchObject({ position: null, ended: true })
        expect(normalizeStat({ state: "viewing", position: 3, slides: 3, ended: true })).toMatchObject({ position: null, ended: true })
        expect(normalizeStat({ state: "viewing", position: null, slides: 3 })).toMatchObject({ ended: true })
        expect(normalizeStat({ state: "editing", position: 1, slides: 3 })).toEqual({ state: "editing", position: 1, slides: 3 })
    })

    it("keeps the last known position while PowerPoint reads 0 during a transition", async () => {
        const { normalizeStat } = await load()
        normalizeStat({ state: "viewing", position: 2, slides: 5 })
        expect(normalizeStat({ state: "viewing", position: 0, slides: 5 })).toMatchObject({ position: 2, transitioning: true })
        expect(normalizeStat({ state: "viewing", position: 3, slides: 5 })).toMatchObject({ position: 3, transitioning: false })
    })

    it("holds a Next that arrives during a transition until the position is back, then sends it once", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            const positions = [0, 0, 0, 2]
            show.stat.mockImplementation(async () => ({ state: "viewing", position: positions.length > 1 ? positions.shift() : positions[0], slides: 5 }))
            // the last poll saw a transition
            await presentationControl({ action: "next", token: "t1" })
            expect(show.next).toHaveBeenCalledTimes(1)
            await vi.advanceTimersByTimeAsync(100)

            const first = presentationControl({ action: "next", token: "t1" })
            // more presses while it waits collapse into the held one
            const more = [presentationControl({ action: "next", token: "t1" }), presentationControl({ action: "next", token: "t1" })]
            await vi.advanceTimersByTimeAsync(100)
            expect(show.next).toHaveBeenCalledTimes(1)
            await vi.advanceTimersByTimeAsync(600)
            await Promise.all([first, ...more])

            expect(show.next).toHaveBeenCalledTimes(2)
        } finally {
            vi.useRealTimers()
        }
    })

    it("sends right away when the show is not in a transition", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
        const before = h.instances[0].stat.mock.calls.length

        await presentationControl({ action: "next", token: "t1" })

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
        expect(h.instances[0].stat.mock.calls.length).toBe(before)
    })

    it("gives up waiting after 2.5 s and sends anyway", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            show.stat.mockImplementation(async () => ({ state: "viewing", position: 0, slides: 5 }))
            await presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(100)
            show.next.mockClear()

            const held = presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(3000)
            await held

            expect(show.next).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it("normalizes carriage returns and vertical tabs in titles and notes", async () => {
        h.info = { titles: ["Sunday\u000bService", "a\r\nb"], notes: ["line one\rline two\u000bline three", "x"] }
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })

        const last = h.sent.mock.calls.map((c) => c[1]).filter((state) => state?.info?.titles?.length)
        const info = last[last.length - 1].info
        expect(info.titles).toEqual(["Sunday Service", "a b"])
        expect(info.notes[0]).toBe("line one\nline two\nline three")
    })
})

describe("starting flag", () => {
    it("allows a new start after the app could not be created", async () => {
        const { startSlideshow } = await load()
        h.construct = () => {
            throw new Error("boom")
        }
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        expect(h.instances).toHaveLength(0)

        h.construct = undefined
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        expect(h.instances).toHaveLength(1)
    })

    it("allows a new start after an unexpected error and a missing program name", async () => {
        const { startSlideshow } = await load()
        h.focus.mockImplementationOnce(() => {
            throw new Error("focus failed")
        })
        await startSlideshow({ path: "deck.pptx", program: undefined as any })
        expect(h.instances).toHaveLength(1)

        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        expect(h.instances).toHaveLength(2)
    })
})

// A Windows service PC runs exactly the v1.16.1 timing for the poll after a step and for the slide pictures. The fade re-poll and the
// renderer-idle backoff are for the macOS connector only.
describe("Windows keeps the v1.16.1 timing", () => {
    const states = () => h.sent.mock.calls.filter((c) => c[1]?.id === "deck.pptx").map((c) => c[1])

    it("win32: the poll after a step is one stat, recorded at once, then only the 5 s cadence (no 150 ms re-poll)", async () => {
        vi.useFakeTimers()
        try {
            h.platform = "win32"
            h.stat = { state: "viewing", position: 2, slides: 4 }
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            const show = h.instances[0]
            const calls: { at: number; position: number }[] = []
            let step = 0
            show.next.mockImplementation(async () => void (step = Date.now()))
            show.stat.mockImplementation(async () => {
                // the fade after the step lasts 1.7 s
                const position = step && Date.now() - step < 1700 ? 0 : step ? 3 : 2
                calls.push({ at: step ? Date.now() - step : -1, position })
                return { state: "viewing", slides: 4, position }
            })
            h.sent.mockClear()

            await presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(4900)

            // exactly one stat in the first 5 s: the post-step poll, at once, and it saw the fade (position 0)
            expect(calls).toEqual([{ at: 0, position: 0 }])
            // what it published is the transition with the previous slide, nothing newer until the next regular poll
            expect(states()[0]).toMatchObject({ stat: { position: 2, transitioning: true } })
            expect(states().some((state) => state.stat.transitioning === false)).toBe(false)

            await vi.advanceTimersByTimeAsync(200)
            expect(calls).toEqual([
                { at: 0, position: 0 },
                { at: 5000, position: 3 }
            ])
            expect(states().some((state) => state.stat.position === 3 && state.stat.transitioning === false)).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })

    it("win32: after a fade that nobody polled, a presenter fade starts and a Next comes 3.5 s after the step: it is held and checked, not swallowed", async () => {
        vi.useFakeTimers()
        try {
            h.platform = "win32"
            h.stat = { state: "viewing", position: 2, slides: 4 }
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            const show = h.instances[0]
            const calls: { at: number; position: number }[] = []
            let step = 0
            show.next.mockImplementation(async () => {
                if (!step) step = Date.now()
            })
            show.stat.mockImplementation(async () => {
                // the Controller's step fades for 1.7 s, then the presenter starts another fade at 3 s (4.7 s)
                const at = step ? Date.now() - step : -1
                const position = !step ? 2 : at < 1700 || (at >= 3000 && at < 4700) ? 0 : 3
                calls.push({ at, position })
                return { state: "viewing", slides: 4, position }
            })

            await presentationControl({ action: "next", token: "t1" })
            // the first fade has settled; no poll saw it (v1.16.1 asks once, right after the step)
            await vi.advanceTimersByTimeAsync(3500)
            expect(calls).toEqual([{ at: 0, position: 0 }])
            expect(show.next).toHaveBeenCalledTimes(1)

            // the operator presses Next 3.5 s after the step: the recorded position is still 0, so the press waits and asks every 150 ms
            const second = presentationControl({ action: "next", token: "t1" })
            await vi.advanceTimersByTimeAsync(1000)
            expect(show.next).toHaveBeenCalledTimes(1)
            await vi.advanceTimersByTimeAsync(400)
            await second

            expect(show.next).toHaveBeenCalledTimes(2)
            // the checks: 3500, 3650 ... 4550 read the presenter's fade (0), 4700 reads the slide
            const checks = calls.filter((call) => call.at >= 3500 && call.at <= 4700).slice(0, 9)
            expect(checks.map((call) => call.at)).toEqual([3500, 3650, 3800, 3950, 4100, 4250, 4400, 4550, 4700])
            expect(checks.map((call) => call.position)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 3])
        } finally {
            vi.useRealTimers()
        }
    })

    describe("slide pictures", () => {
        // a connector whose first background export waits until a step cancels it (as the Windows queue does), then exports
        async function cancelledByNext(platform: string) {
            h.platform = platform
            h.pictures = true
            h.stat = { state: "viewing", position: 1, slides: 5 }
            const { startSlideshow, presentationControl } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "out1" })
            const show = h.instances[0]
            // the first two were exported before START
            expect(h.exported).toEqual([1, 2])
            const attempts: { index: number; at: number }[] = []
            let cancel: ((reason: string) => void) | null = null
            let origin = 0
            show.exportSlide.mockImplementation(
                (index: number) =>
                    new Promise<void>((resolve, reject) => {
                        attempts.push({ index, at: Date.now() - origin })
                        if (attempts.length === 1) cancel = reject
                        else resolve()
                    })
            )
            show.next.mockImplementation(async () => {
                cancel?.("export cancelled")
                cancel = null
            })

            // the first background export starts after the 3 s quiet moment and waits
            await vi.advanceTimersByTimeAsync(3600)
            expect(attempts.map((attempt) => attempt.index)).toEqual([3])

            // the Next cancels it
            origin = Date.now()
            await presentationControl({ action: "next", token: "t1" })
            return { attempts, advance: (ms: number) => vi.advanceTimersByTimeAsync(ms) }
        }

        it("win32: a Next that cancels a queued export resumes the missing pictures after the 3 s quiet period, no renderer backoff", async () => {
            vi.useFakeTimers()
            try {
                const { attempts, advance } = await cancelledByNext("win32")

                await advance(2900)
                expect(attempts).toHaveLength(1)
                // the 500 ms checks of v1.16.1 find the quiet period over at 3.0 s
                await advance(700)
                expect(attempts.map((attempt) => attempt.index).slice(0, 2)).toEqual([3, 3])
                expect(attempts[1].at).toBeGreaterThanOrEqual(3000)
                expect(attempts[1].at).toBeLessThanOrEqual(3500)
            } finally {
                vi.useRealTimers()
            }
        })

        it("darwin: the same cancel waits for the renderer to be idle (5 s) before the next try", async () => {
            vi.useFakeTimers()
            try {
                const { attempts, advance } = await cancelledByNext("darwin")

                await advance(4900)
                expect(attempts).toHaveLength(1)
                await advance(400)
                expect(attempts.map((attempt) => attempt.index).slice(0, 2)).toEqual([3, 3])
                expect(attempts[1].at).toBeGreaterThanOrEqual(5000)
            } finally {
                vi.useRealTimers()
            }
        })
    })
})
