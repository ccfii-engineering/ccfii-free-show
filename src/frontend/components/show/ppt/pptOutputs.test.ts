import { describe, expect, it } from "vitest"
import { findPptOutput, pptScreenTargets } from "./pptOutputs"

const ppt = { type: "ppt", id: "deck.pptx" }

describe("findPptOutput", () => {
    it("finds the deck on the second output when the first shows nothing", () => {
        const outputs = { a: { enabled: true, active: false, out: {} }, b: { enabled: true, active: true, out: { slide: ppt } } }
        expect(findPptOutput(outputs, "deck.pptx")).toEqual({ outputId: "b", slide: ppt })
    })

    it("ignores other decks, disabled and stage outputs", () => {
        const outputs = { a: { enabled: false, out: { slide: ppt } }, b: { enabled: true, stageOutput: "s", out: { slide: ppt } }, c: { enabled: true, out: { slide: { type: "ppt", id: "other.pptx" } } } }
        expect(findPptOutput(outputs, "deck.pptx")).toBeNull()
        expect(findPptOutput(outputs)?.outputId).toBe("c")
    })

    it("returns null for no outputs or no ppt slide", () => {
        expect(findPptOutput({}, "deck.pptx")).toBeNull()
        expect(findPptOutput({ a: { enabled: true, out: { slide: { id: "x" } } } }, "deck.pptx")).toBeNull()
    })
})

describe("pptScreenTargets", () => {
    const slide = { type: "ppt", id: "deck.pptx", launchToken: "t1" }
    const outputs = { a: { out: { slide } }, b: { out: { slide: { ...slide, launchToken: "old" } } }, c: { out: { slide: { type: "ppt", id: "other.pptx", launchToken: "t1" } } }, d: { out: {} } }

    it("only returns outputs showing this deck for this launch", () => {
        expect(pptScreenTargets(outputs, "deck.pptx", "t1", false)).toEqual(["a"])
    })

    it("returns nothing for a locked output or without a launch", () => {
        expect(pptScreenTargets(outputs, "deck.pptx", "t1", true)).toEqual([])
        expect(pptScreenTargets(outputs, "deck.pptx", "", false)).toEqual([])
    })
})
