import { beforeEach, describe, expect, it, vi } from "vitest"
import { createPptLaunch } from "./pptLaunch"

function setup(outputs: string[] = ["A"]) {
    let counter = 0
    const timers = new Map<number, { run: () => void; ms: number }>()
    let timerId = 0
    const fx = {
        newToken: vi.fn(() => "t" + ++counter),
        start: vi.fn(),
        stop: vi.fn(),
        showSlide: vi.fn(),
        targetOutputs: vi.fn(() => outputs),
        clearBackground: vi.fn(),
        clearSlide: vi.fn(),
        resetState: vi.fn(),
        chooseWindow: vi.fn(),
        alert: vi.fn(),
        outputName: vi.fn((id: string) => "Screen " + id),
        setTimer: vi.fn((run: () => void, ms: number) => {
            timers.set(++timerId, { run, ms })
            return timerId
        }),
        clearTimer: vi.fn((id: unknown) => timers.delete(id as number))
    }
    const launch = createPptLaunch(fx, { bootMs: 30000, frameMs: 5000 })
    const fire = (ms: number) => [...timers.entries()].filter(([, t]) => t.ms === ms).forEach(([id, t]) => (timers.delete(id), t.run()))
    return { fx, launch, fire }
}

const state = (token: string, extra: any = {}) => ({ id: "deck.pptx", token, stat: { state: "viewing", position: 1, slides: 3 }, info: {}, ...extra })
const cleared = (token: string) => ({ token })
const frame = (outputId: string, token = "t1", path = "deck.pptx") => ({ path, outputId, token })

describe("pptLaunch", () => {
    let t: ReturnType<typeof setup>
    beforeEach(() => {
        t = setup()
    })

    it("starts booting with a token and leaves the output alone", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.phase()).toBe("booting")
        expect(t.fx.start).toHaveBeenCalledWith({ path: "deck.pptx", program: "PowerPoint", token: "t1" })
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("goes live only for a viewing state of this deck and launch", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")

        t.launch.onState(state("t1", { stat: { state: "editing", position: 1, slides: 3 } }))
        expect(t.launch.onState(state("old"))).toBe(false)
        expect(t.launch.onState(state("t1", { id: "other.pptx" }))).toBe(false)
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("booting")

        expect(t.launch.onState(state("t1"))).toBe(true)
        expect(t.launch.phase()).toBe("live")
        expect(t.fx.showSlide).toHaveBeenCalledWith("deck.pptx", "Deck", "t1")
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("checks the token on every state, live or not", () => {
        expect(t.launch.onState(cleared("t1"))).toBe(false)
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.onState(cleared("other"))).toBe(false)
        expect(t.launch.onState({})).toBe(false)
        expect(t.launch.onState(cleared("t1"))).toBe(true)
    })

    it("ignores a frame with a stale token or from a mirror that is not a target output", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))

        t.launch.onFrame(frame("A", "stale"))
        t.launch.onFrame(frame("stage-mirror"))
        expect(t.launch.phase()).toBe("live")
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onFrame(frame("A"))
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).toHaveBeenCalledWith("A")
    })

    it("ignores a frame before the deck is live or for another deck", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onFrame(frame("A"))
        t.launch.onState(state("t1"))
        t.launch.onFrame(frame("A", "t1", "other.pptx"))
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("goes on air with the first output and clears each output's background only after its own frame", () => {
        t = setup(["A", "B"])
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))

        t.launch.onFrame(frame("A"))
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).toHaveBeenCalledWith("A")
        expect(t.fx.clearBackground).not.toHaveBeenCalledWith("B")

        t.launch.onFrame(frame("A"))
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)

        t.launch.onFrame(frame("B"))
        expect(t.fx.clearBackground).toHaveBeenCalledWith("B")
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(2)
    })

    it("times out booting: alert, stop, back to idle, and ignore a late live state", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.fire(30000)

        expect(t.fx.alert).toHaveBeenCalledTimes(1)
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.launch.phase()).toBe("idle")
        expect(t.launch.onState(state("t1"))).toBe(false)
        expect(t.fx.showSlide).not.toHaveBeenCalled()
    })

    it("opens the window chooser when no frame arrives, keeps the output, and still accepts a late frame", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.fire(5000)

        expect(t.fx.alert).toHaveBeenCalledTimes(1)
        expect(t.fx.chooseWindow).toHaveBeenLastCalledWith(true)
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("live")

        t.launch.onFrame(frame("A"))
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.chooseWindow).toHaveBeenLastCalledWith(false)
    })

    it("cancels a launch during boot: stops the app and ignores the late status", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancel()

        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.fx.resetState).toHaveBeenCalled()
        expect(t.launch.phase()).toBe("idle")
        expect(t.launch.onState(state("t1"))).toBe(false)
        t.launch.onFrame(frame("A"))
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("cancels while waiting for the frame without clearing the background later", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.cancel()

        t.launch.onFrame(frame("A"))
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("does not close an on-air deck when the output is cleared", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.onFrame(frame("A"))
        t.launch.cancel()

        expect(t.fx.stop).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("idle")
    })

    it("goes idle when the deck stops answering on air, keeps the slide, and takes data back when it answers again", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.onFrame(frame("A"))

        expect(t.launch.onState(cleared("t1"))).toBe(true)
        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.clearSlide).not.toHaveBeenCalled()
        expect(t.fx.stop).not.toHaveBeenCalled()

        expect(t.launch.onState(state("t1"))).toBe(true)
        expect(t.launch.onState(state("other"))).toBe(false)
    })

    it("takes the slide down when the deck ends before it has a frame", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.onState(cleared("t1"))

        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.clearSlide).toHaveBeenCalledTimes(1)
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
    })

    it("cancels only when another deck is shown", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancelUnless("deck.pptx")
        expect(t.launch.phase()).toBe("booting")
        t.launch.cancelUnless("other.pptx")
        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
    })

    it("restarts with a new token and keeps the old capture on air until the new frame", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.onFrame(frame("A"))
        t.fx.clearBackground.mockClear()
        t.fx.showSlide.mockClear()

        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.phase()).toBe("booting")
        expect(t.fx.start).toHaveBeenLastCalledWith({ path: "deck.pptx", program: "PowerPoint", token: "t2" })
        expect(t.launch.onState(state("t1"))).toBe(false)
        t.launch.onFrame(frame("A", "t1"))
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onState(state("t2"))
        expect(t.fx.showSlide).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
        t.launch.onFrame(frame("A", "t2"))
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
    })

    it("keeps a frame timeout per output: a failed second capture is reported by name", () => {
        t = setup(["A", "B"])
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.onFrame(frame("A"))
        expect(t.launch.phase()).toBe("onAir")

        t.fire(5000)
        expect(t.fx.alert).toHaveBeenCalledTimes(1)
        expect(t.fx.alert.mock.calls[0][0]).toContain("Screen B")
        expect(t.fx.alert.mock.calls[0][0]).not.toContain("Screen A")
        expect(t.fx.chooseWindow).toHaveBeenLastCalledWith(true)
        expect(t.fx.clearBackground).not.toHaveBeenCalledWith("B")

        // B gets its frame late: the chooser closes
        t.launch.onFrame(frame("B"))
        expect(t.fx.chooseWindow).toHaveBeenLastCalledWith(false)
        expect(t.fx.clearBackground).toHaveBeenCalledWith("B")
    })

    it("waits again for the frame after the operator picks a window", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.fire(5000)
        expect(t.fx.alert).toHaveBeenCalledTimes(1)

        t.launch.retryFrames()
        expect(t.fx.chooseWindow).toHaveBeenLastCalledWith(false)
        t.fire(5000)
        expect(t.fx.alert).toHaveBeenCalledTimes(2)

        t.launch.retryFrames()
        t.launch.onFrame(frame("A"))
        expect(t.launch.phase()).toBe("onAir")
        t.fire(5000)
        expect(t.fx.alert).toHaveBeenCalledTimes(2)
    })
})
