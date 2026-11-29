import { beforeEach, describe, expect, it, vi } from "vitest"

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
    closeDeck: vi.fn(async () => {}),
    copies: [] as string[],
    winCreated: 0,
    platform: "win32",
    openGate: undefined as undefined | Promise<void>,
    cleanup: vi.fn(async () => {}),
    expectedDeck: null as any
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
        })
        end = vi.fn()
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
vi.mock("../OutputHelper", () => ({ OutputHelper: { getAllOutputs: () => [] } }))
vi.mock("../helpers/OutputValues", () => ({ OutputValues: { updateValue: vi.fn() } }))

async function load() {
    vi.resetModules()
    return await import("./presentation")
}

beforeEach(() => {
    h.platform = "win32"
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
    h.closeDeck.mockClear()
    h.copies.length = 0
    h.winCreated = 0
    h.cleanup.mockClear()
    h.expectedDeck = null
    h.stat = { state: "viewing", position: 3, slides: 3 }
    h.info = { titles: ["a", "b", "c"], notes: ["x", "y", "z"] }
})

describe("presentation control", () => {
    it("still advances on the last slide so click animations can play", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

        await presentationControl({ action: "next" })

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
    })

    it("debounces rapid next calls", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

        await presentationControl({ action: "next" })
        await presentationControl({ action: "next" })

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
    })

    it("steps once when two next calls arrive before the first finishes", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
        let release = () => {}
        h.instances[0].next.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)))

        const first = presentationControl({ action: "next" })
        const second = presentationControl({ action: "next" })
        release()
        await Promise.all([first, second])

        expect(h.instances[0].next).toHaveBeenCalledTimes(1)
    })

    it("sends an empty state when the slideshow is stopped", async () => {
        const { startSlideshow, presentationControl } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
        h.sent.mockClear()

        await presentationControl({ action: "stop" })

        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true))
        await presentationControl({ action: "next" })
        expect(h.instances[0].next).not.toHaveBeenCalled()
    })

    it("sends an empty state when the app could not be created", async () => {
        const { startSlideshow } = await load()
        h.construct = () => {
            throw new Error("boom")
        }
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

        expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)
    })

    it("sends titles and notes as arrays even when the app reports none", async () => {
        h.info = undefined
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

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
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

            expect(states()).toHaveLength(1)
            expect(states()[0]).toMatchObject({ stat: { position: 3, slides: 3 }, info: { titles: [], notes: [] } })

            await vi.advanceTimersByTimeAsync(5000)
            expect(h.instances[0].stat).toHaveBeenCalledTimes(2)
        } finally {
            vi.useRealTimers()
        }
    })

    it("clears the state when stat() fails, keeps polling, and goes live again on recovery", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
            const stat = h.instances[0].stat
            stat.mockRejectedValue("still no active presentation")
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)
            expect(states()).toEqual([])

            stat.mockResolvedValue({ state: "viewing", position: 2, slides: 3 })
            await vi.advanceTimersByTimeAsync(5000)
            expect(states()[0]).toMatchObject({ stat: { state: "viewing", position: 2 } })
        } finally {
            vi.useRealTimers()
        }
    })

    it("marks the end screen (viewing with a null position) as ended", async () => {
        h.stat = { state: "viewing", position: null, slides: 4 }
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })

        const live = h.sent.mock.calls.map((c) => c[1]).find((state) => state?.id === "deck.pptx")
        expect(live.stat).toMatchObject({ state: "viewing", position: null, ended: true })
    })

    it("keeps the last good titles and notes when a later info() fails", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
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
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
            let release: (value: any) => void = () => {}
            h.instances[0].stat.mockImplementation(() => new Promise((resolve) => (release = resolve)))
            await vi.advanceTimersByTimeAsync(5000)
            h.sent.mockClear()

            await presentationControl({ action: "stop" })
            await vi.advanceTimersByTimeAsync(10)
            release({ state: "viewing", position: 1, slides: 3 })
            await vi.advanceTimersByTimeAsync(10)

            expect(states()).toEqual([])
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
        expect(h.instances[0].stat).not.toHaveBeenCalled()
    })

    it("times out a stalled poll, clears the state and keeps polling", async () => {
        vi.useFakeTimers()
        try {
            const { startSlideshow } = await load()
            await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
            h.instances[0].stat.mockImplementation(() => new Promise(() => {}))
            h.sent.mockClear()

            await vi.advanceTimersByTimeAsync(5000)
            await vi.advanceTimersByTimeAsync(4100)
            expect(h.sent.mock.calls.some((c) => c[1] && c[1].id === undefined)).toBe(true)

            await vi.advanceTimersByTimeAsync(5000)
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

    it("does not touch the user's presentations or quit the app on quit", async () => {
        const { startSlideshow, shutdownPresentation } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        await shutdownPresentation()

        expect(h.instances[0].close).not.toHaveBeenCalled()
        expect(h.instances[0].stop).not.toHaveBeenCalled()
    })
})

describe("starting flag", () => {
    it("allows a new start after the app could not be created", async () => {
        const { startSlideshow } = await load()
        h.construct = () => {
            throw new Error("boom")
        }
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
        expect(h.instances).toHaveLength(0)

        h.construct = undefined
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
        expect(h.instances).toHaveLength(1)
    })

    it("allows a new start after an unexpected error and a missing program name", async () => {
        const { startSlideshow } = await load()
        h.focus.mockImplementationOnce(() => {
            throw new Error("focus failed")
        })
        await startSlideshow({ path: "deck.pptx", program: undefined as any })
        expect(h.instances).toHaveLength(1)

        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })
        expect(h.instances).toHaveLength(2)
    })
})
