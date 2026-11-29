import { beforeEach, describe, expect, it, vi } from "vitest"
import { createPptLaunch, deckNeedsStop, slideAffectsDeck } from "./pptLaunch"

function setup(target = "A") {
    let counter = 0
    const timers = new Map<number, { run: () => void; ms: number }>()
    let timerId = 0
    const fx = {
        newToken: vi.fn(() => "t" + ++counter),
        start: vi.fn(),
        stop: vi.fn(),
        showSlide: vi.fn(),
        targetOutput: vi.fn(() => target),
        clearBackground: vi.fn(),
        resetState: vi.fn(),
        alert: vi.fn(),
        setTimer: vi.fn((run: () => void, ms: number) => {
            timers.set(++timerId, { run, ms })
            return timerId
        }),
        clearTimer: vi.fn((id: unknown) => timers.delete(id as number))
    }
    const launch = createPptLaunch(fx, { bootMs: 30000 })
    const fire = (ms: number) => [...timers.entries()].filter(([, t]) => t.ms === ms).forEach(([id, t]) => (timers.delete(id), t.run()))
    return { fx, launch, fire, timers }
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
        expect(t.fx.start).toHaveBeenCalledWith({ path: "deck.pptx", program: "PowerPoint", token: "t1", outputId: "A" })
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.fx.clearBackground).not.toHaveBeenCalled()
    })

    it("is on air as soon as PowerPoint reports a viewing show for this deck and launch, without waiting for a frame", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")

        t.launch.onState(state("t1", { stat: { state: "editing", position: 1, slides: 3 } }))
        expect(t.launch.onState(state("old"))).toBe(false)
        expect(t.launch.onState(state("t1", { id: "other.pptx" }))).toBe(false)
        expect(t.fx.showSlide).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("booting")

        expect(t.launch.onState(state("t1"))).toBe(true)
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.showSlide).toHaveBeenCalledWith("deck.pptx", "Deck", "t1", "A")
        // no frame was needed, and nothing waits for one
        expect(t.fx.alert).not.toHaveBeenCalled()
        t.fire(5000)
        expect(t.fx.alert).not.toHaveBeenCalled()
    })

    it("checks the token on every state, live or not", () => {
        expect(t.launch.onState(cleared("t1"))).toBe(false)
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.onState(cleared("other"))).toBe(false)
        expect(t.launch.onState({})).toBe(false)
        expect(t.launch.onState(cleared("t1"))).toBe(true)
    })

    it("uses a capture frame only as a preview: the target output drops its old background once", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onFrame(frame("A"))
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onState(state("t1"))
        t.launch.onFrame(frame("A", "stale"))
        t.launch.onFrame(frame("stage-mirror"))
        t.launch.onFrame(frame("B"))
        t.launch.onFrame(frame("A", "t1", "other.pptx"))
        expect(t.fx.clearBackground).not.toHaveBeenCalled()

        t.launch.onFrame(frame("A"))
        t.launch.onFrame(frame("A"))
        expect(t.fx.clearBackground).toHaveBeenCalledTimes(1)
        expect(t.fx.clearBackground).toHaveBeenCalledWith("A")
    })

    it("puts the ppt slide only on the target output", () => {
        t = setup("B")
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.target()).toBe("B")
        t.launch.onState(state("t1"))
        expect(t.fx.showSlide).toHaveBeenCalledWith("deck.pptx", "Deck", "t1", "B")
        expect(t.fx.showSlide).toHaveBeenCalledTimes(1)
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

    it("cancels a launch during boot: stops the app and ignores the late status", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancel()

        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.fx.resetState).toHaveBeenCalled()
        expect(t.launch.phase()).toBe("idle")
        expect(t.launch.onState(state("t1"))).toBe(false)
        expect(t.fx.showSlide).not.toHaveBeenCalled()
    })

    it("stops a live deck when something else replaces it on the output (scripture, another show)", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))

        // setOutput with other content calls cancel, the deck must not stay fullscreen on the projector
        t.launch.cancelUnless("scripture-id")

        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.fx.resetState).toHaveBeenCalled()
        expect(t.launch.phase()).toBe("idle")
    })

    it("stops a live deck on Clear and not twice for a launch that is already idle", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.launch.cancel()
        t.launch.cancel()
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
    })

    it("Clear All stops by what runs, also after the slide was replaced", () => {
        const live = { id: "deck.pptx", stat: { state: "viewing", position: 1, slides: 3 } }
        expect(deckNeedsStop(false, live)).toBe(true)
        expect(deckNeedsStop(true, {})).toBe(true)
        expect(deckNeedsStop(false, {})).toBe(false)
        expect(deckNeedsStop(false, { id: "deck.pptx", stat: { state: "editing" } })).toBe(false)
    })

    it("goes idle when the show ends or stops answering, and a live state after that is never accepted", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))

        expect(t.launch.onState(cleared("t1"))).toBe(true)
        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.stop).not.toHaveBeenCalled()

        // the show came back (after a reconnect): it is not made live again, it is stopped
        expect(t.launch.onState(state("t1"))).toBe(false)
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.showSlide).toHaveBeenCalledTimes(1)
    })

    it("asks Electron to stop a live show of an unknown or ended token when no launch runs", () => {
        expect(t.launch.onState(state("unknown"))).toBe(false)
        expect(t.fx.stop).toHaveBeenCalledTimes(1)

        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancel()
        t.fx.stop.mockClear()
        expect(t.launch.onState(state("t1"))).toBe(false)
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
    })

    it("ignores, without stopping, a live state of another token while a launch is running", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.onState(state("old"))).toBe(false)
        t.launch.onState(state("t1"))
        expect(t.launch.onState(state("old"))).toBe(false)
        expect(t.fx.stop).not.toHaveBeenCalled()
        expect(t.launch.phase()).toBe("onAir")
    })

    it("selecting another project item does not stop a deck that is on air, but cancels one that is still booting", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancelBootingUnless("hymn")
        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.stop).toHaveBeenCalledTimes(1)

        t.fx.stop.mockClear()
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t2"))
        t.launch.cancelBootingUnless("hymn")
        t.launch.cancelBootingUnless("")
        expect(t.launch.phase()).toBe("onAir")
        expect(t.fx.stop).not.toHaveBeenCalled()
        // replacing it on its output still stops it
        t.launch.cancelUnless("hymn")
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
    })

    it("Clear All cancels a booting launch with its own token, even with nothing on the outputs", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancel()
        expect(t.fx.stop).toHaveBeenCalledWith("t1")

        // a second launch (the queued one) is cancelled with its own token
        t.launch.launch("other.pptx", "PowerPoint", "Other")
        t.launch.cancel()
        expect(t.fx.stop).toHaveBeenLastCalledWith("t2")
    })

    it("cancels only when another deck is shown", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.cancelUnless("deck.pptx")
        expect(t.launch.phase()).toBe("booting")
        t.launch.cancelUnless("other.pptx")
        expect(t.launch.phase()).toBe("idle")
        expect(t.fx.stop).toHaveBeenCalledTimes(1)
    })

    it("restarts with a new token: the old generation can no longer drive the launch", () => {
        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        t.launch.onState(state("t1"))
        t.fx.showSlide.mockClear()

        t.launch.launch("deck.pptx", "PowerPoint", "Deck")
        expect(t.launch.phase()).toBe("booting")
        expect(t.fx.start).toHaveBeenLastCalledWith({ path: "deck.pptx", program: "PowerPoint", token: "t2", outputId: "A" })
        expect(t.launch.onState(state("t1"))).toBe(false)

        t.launch.onState(state("t2"))
        expect(t.fx.showSlide).toHaveBeenCalledTimes(1)
        expect(t.launch.phase()).toBe("onAir")
    })

    it("lyrics for the second of two outputs leave the deck alone, lyrics for both stop it", () => {
        const outputs = { projector: { out: { slide: { type: "ppt", id: "deck.pptx" } } }, second: { out: {} } }
        expect(slideAffectsDeck(outputs, ["second"], false, "projector")).toBe(false)
        expect(slideAffectsDeck(outputs, ["projector"], false, "projector")).toBe(true)
        expect(slideAffectsDeck(outputs, ["projector", "second"], false, "projector")).toBe(true)
        // no deck
        expect(slideAffectsDeck(outputs, ["projector"], false, "")).toBe(false)
    })

    it("while the launch is booting only a write to the target output cancels it", () => {
        const outputs = { projector: { out: {} }, second: { out: {} } }
        expect(slideAffectsDeck(outputs, ["second"], true, "projector")).toBe(false)
        expect(slideAffectsDeck(outputs, ["projector"], true, "projector")).toBe(true)
        expect(slideAffectsDeck(outputs, ["projector"], false, "projector")).toBe(false)
    })
})
