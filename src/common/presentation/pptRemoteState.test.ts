import { describe, expect, it } from "vitest"
import { toRemotePptState } from "./pptRemoteState"

const data = { id: "deck.pptx", stat: { state: "viewing", position: 2, slides: 3 }, info: { titles: ["One", "Two", "Three"], notes: ["n1", "n2\nsecond line", "n3"] } }

describe("toRemotePptState", () => {
    it("maps the current slide's number, title and notes", () => {
        expect(toRemotePptState(data)).toEqual({ id: "deck.pptx", position: 2, slides: 3, title: "Two", notes: "n2\nsecond line" })
    })

    it("returns null when there is no running presentation", () => {
        expect(toRemotePptState(null)).toBeNull()
        expect(toRemotePptState({})).toBeNull()
        expect(toRemotePptState({ id: "deck.pptx", stat: {}, info: {} })).toBeNull()
        expect(toRemotePptState({ id: "deck.pptx", stat: { state: "viewing", position: 1, slides: 0 } })).toBeNull()
    })

    it("treats only a viewing slideshow as live", () => {
        for (const state of ["editing", "started", "closed", "running", undefined]) {
            expect(toRemotePptState({ ...data, stat: { state, position: 2, slides: 3 } })).toBeNull()
        }
        expect(toRemotePptState({ ...data, stat: { state: "playing", position: 2, slides: 3 } })).toBeNull()
    })

    it("maps the end screen (null position while viewing) to an ended state, not slide 1", () => {
        const ended = toRemotePptState({ ...data, stat: { state: "viewing", position: null, slides: 4 } })
        expect(ended).toEqual({ id: "deck.pptx", position: 4, slides: 4, title: "End of slideshow", notes: "", ended: true })
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: 1, slides: 4, ended: true } })?.ended).toBe(true)
        expect(toRemotePptState({ ...data, stat: { state: "editing", position: null, slides: 4 } })).toBeNull()
    })

    it("tolerates missing titles and notes", () => {
        expect(toRemotePptState({ id: "a", stat: { state: "viewing", position: 1, slides: 2 } })).toEqual({ id: "a", position: 1, slides: 2, title: "", notes: "" })
        expect(toRemotePptState({ id: "a", stat: { state: "viewing", position: 1, slides: 2 }, info: { titles: "x", notes: null } })).toEqual({ id: "a", position: 1, slides: 2, title: "", notes: "" })
    })

    it("tolerates notes shorter than the slide count and non-string entries", () => {
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: 3, slides: 3 }, info: { titles: ["One"], notes: ["n1", 4] } })).toMatchObject({ title: "", notes: "" })
    })

    it("clamps an out-of-range position", () => {
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: 9, slides: 3 } })?.position).toBe(3)
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: 0, slides: 3 } })?.position).toBe(1)
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: "x", slides: 3 } })?.position).toBe(1)
    })

    it("keeps notes on the last slide and strips control characters", () => {
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: 3, slides: 3 }, info: { titles: [], notes: ["a", "b", "x\u0000y\u0007z"] } })?.notes).toBe("xyz")
    })

    it("caps very long notes", () => {
        expect(toRemotePptState({ ...data, info: { titles: [], notes: ["", "x".repeat(50000)] } })?.notes.length).toBe(20000)
    })

    it("reports the click index and count, and a running transition", () => {
        const state = toRemotePptState({ ...data, stat: { state: "viewing", position: 2, slides: 3, click: 1, clicks: 3, transitioning: true } })
        expect(state).toMatchObject({ click: 1, clicks: 3, transitioning: true })
        expect(toRemotePptState({ ...data, stat: { state: "viewing", position: 2, slides: 3, click: 0, clicks: 0 } })).not.toHaveProperty("clicks")
    })

    it("turns CR and vertical tab into line breaks in notes and spaces in titles", () => {
        const state = toRemotePptState({ ...data, stat: { state: "viewing", position: 1, slides: 3 }, info: { titles: ["Sunday\u000bService"], notes: ["one\rtwo\u000bthree"] } })
        expect(state?.title).toBe("Sunday Service")
        expect(state?.notes).toBe("one\ntwo\nthree")
    })
})
