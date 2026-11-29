import { beforeEach, describe, expect, it, vi } from "vitest"
import { createPptLaunch } from "./pptLaunch"

function setup() {
    let counter = 0
    const timers = new Map<number, { run: () => void; ms: number }>()
    let timerId = 0
    const fx = {
        newToken: vi.fn(() => "t" + ++counter),
        start: vi.fn(),
        stop: vi.fn(),
        showSlide: vi.fn(),
        clearBackground: vi.fn(),
        alert: vi.fn(),
        setTimer: vi.fn((run: () => void, ms: number) => {
            timers.set(++timerId, { run, ms })
            return timerId
        }),
        clearTimer: vi.fn((id: unknown) => timers.delete(id as number))
    }
    const launch = createPptLaunch(fx, { bootMs: 30000, frameMs: 5000 })
    const fire = (ms: number) => [...timers.entries()].filter(([, t]) => t.ms === ms).forEach(([id, t]) => (timers.delete(id), t.run()))
    return { fx, launch, fire, timers }
}

const state = (token: string, extra: any = {}) => ({ id: "deck.pptx", token, stat: { state: "viewing", position: 1, slides: 3 }, info: {}, ...extra })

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

        // an id match alone (editing, other generation, other deck) does not put the deck on the output
        t.launch.onState(state("t1", { stat: { state: "editing", position: 1, slides: 3 } }))
        expect(t.launch.onState(state("old"))).toBe(false)
        expect(t.launch.onState(state("t1", { id: "other.pptx" }))).toBe(false)
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("booting")

        expect(t.launch.onState(state("t1"))).toBe(true)
        expect(t.launch.phase()).toBe("live")
        expect(t.fx.showSlide).toHaveBeenCalledTimes(1)
        expect(t.fx.showSlide).toHaveBeenCalledWith("deck.pptx", "Deck")
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("clears the background once, only after the output window reports a frame", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onFrame("deck.pptx")
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onState(state("t1"))
        t.launch.onFrame("other.pptx")
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onFrame("deck.pptx")
        t.launch.onFrame("deck.pptx")
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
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

    it("alerts when no frame arrives, keeps the previous output, and still accepts a late frame", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.fire(5000)

        expect(t.fx.alert).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("live")

        t.launch.onFrame("deck.pptx")
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
    })

    it("cancels a launch during boot: stops the app and ignores the late status", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancel()

        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.launch.phase()).toBe("idle")
        expect(t.launch.onState(state("t1"))).toBe(false)
        t.launch.onFrame("deck.pptx")
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("cancels while waiting for the frame without clearing the background later", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.cancel()

        t.launch.onFrame("deck.pptx")
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("does not close an on-air deck when the output is cleared", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.onFrame("deck.pptx")
        t.launch.cancel()

        expect(t.fx.stop).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("idle")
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
        t.launch.onFrame("deck.pptx")
        t.fx.clearBackground.mockClear()
        t.fx.showSlide.mockClear()

        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.phase()).toBe("booting")
        expect(t.fx.start).toHaveBeenLastCalledWith({ path: "deck.pptx", program: "PowerPoint", token: "t2" })
        // the old generation can no longer drive the launch
        expect(t.launch.onState(state("t1"))).toBe(false)
        t.launch.onFrame("deck.pptx")
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onState(state("t2"))
        expect(t.fx.showSlide).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
        t.launch.onFrame("deck.pptx")
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
    })

    it("always lets a cleared state through so controls turn off", () => {
        expect(t.launch.onState({})).toBe(true)
        expect(t.launch.onState({ token: "old" })).toBe(true)
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.onState({ token: "t1" })).toBe(true)
        expect(t.launch.phase()).toBe("booting")
    })
})
