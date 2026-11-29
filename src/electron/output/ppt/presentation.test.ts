import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
    instances: [] as any[],
    construct: undefined as undefined | (() => void),
    focus: vi.fn(),
    sent: vi.fn(),
    stat: { state: "running", position: 3, slides: 3 } as any,
    info: { titles: ["a", "b", "c"], notes: ["x", "y", "z"] } as any
}))

vi.mock("slideshow", () => ({
    default: class {
        connector = { c: { stdin: { setEncoding: vi.fn() }, stdout: { setEncoding: vi.fn() } } }
        next = vi.fn(async () => {})
        prev = vi.fn(async () => {})
        boot = vi.fn(async () => {})
        open = vi.fn(async () => {})
        start = vi.fn(async () => {})
        stop = vi.fn(async () => {})
        end = vi.fn()
        stat = vi.fn(async () => h.stat)
        info = vi.fn(async () => h.info)
        constructor() {
            h.construct?.()
            h.instances.push(this)
        }
    }
}))
vi.mock("../..", () => ({ getMainWindow: () => ({ focus: h.focus }), isProd: true }))
vi.mock("../../IPC/main", () => ({ sendToMain: (...args: any[]) => h.sent(...args) }))
vi.mock("../OutputHelper", () => ({ OutputHelper: { getAllOutputs: () => [] } }))
vi.mock("../helpers/OutputValues", () => ({ OutputValues: { updateValue: vi.fn() } }))

async function load() {
    vi.resetModules()
    return await import("./presentation")
}

beforeEach(() => {
    h.instances.length = 0
    h.construct = undefined
    h.focus.mockReset()
    h.sent.mockReset()
    h.stat = { state: "running", position: 3, slides: 3 }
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

        await vi.waitFor(() => expect(h.sent.mock.calls.some((c) => c[1] && Object.keys(c[1]).length === 0)).toBe(true))
        await presentationControl({ action: "next" })
        expect(h.instances[0].next).not.toHaveBeenCalled()
    })

    it("sends an empty state when the app could not be created", async () => {
        const { startSlideshow } = await load()
        h.construct = () => {
            throw new Error("boom")
        }
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

        expect(h.sent.mock.calls.some((c) => c[1] && Object.keys(c[1]).length === 0)).toBe(true)
    })

    it("sends titles and notes as arrays even when the app reports none", async () => {
        h.info = undefined
        const { startSlideshow } = await load()
        await startSlideshow({ path: "deck.pptx", program: "PowerPoint" })

        const call = h.sent.mock.calls.find((c) => c[1]?.id === "deck.pptx")
        expect(call?.[1].info).toEqual({ titles: [], notes: [] })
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
