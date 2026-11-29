import fs from "node:fs"
import { describe, expect, it } from "vitest"
import { remoteLayout, TABLET_MIN_WIDTH } from "./layout"
import { controllerStep, remoteStep } from "../../../common/presentation/pptStep"
import { isPptViewShown, pptKeyAction } from "./pptKeys"

const input = { closest: (selector: string) => (selector.includes("input") ? {} : null) }
const button = { closest: (selector: string) => (selector.includes("button") ? {} : null) }

describe("pptKeyAction", () => {
    it("maps the next keys, including the ones a clicker sends", () => {
        for (const key of ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"]) expect(pptKeyAction({ key })).toBe("next")
    })

    it("maps the previous keys", () => {
        for (const key of ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"]) expect(pptKeyAction({ key })).toBe("previous")
    })

    it("ignores the black screen keys of clickers and other keys", () => {
        for (const key of ["b", "B", ".", "Escape", "a", "Tab"]) expect(pptKeyAction({ key })).toBeNull()
    })

    it("ignores held keys and shortcuts with a modifier", () => {
        expect(pptKeyAction({ key: "PageDown", repeat: true })).toBeNull()
        expect(pptKeyAction({ key: "ArrowRight", ctrlKey: true })).toBeNull()
        expect(pptKeyAction({ key: "ArrowRight", metaKey: true })).toBeNull()
        expect(pptKeyAction({ key: "ArrowRight", altKey: true })).toBeNull()
    })

    it("ignores keys typed into an input and Space or Enter on a button", () => {
        expect(pptKeyAction({ key: "ArrowRight", target: input })).toBeNull()
        expect(pptKeyAction({ key: " ", target: { isContentEditable: true } })).toBeNull()
        expect(pptKeyAction({ key: " ", target: button })).toBeNull()
        expect(pptKeyAction({ key: "Enter", target: button })).toBeNull()
        // arrows on a button still step
        expect(pptKeyAction({ key: "ArrowRight", target: button })).toBe("next")
    })
})

describe("PowerPoint view", () => {
    it("is shown only for a ppt output slide with a state", () => {
        expect(isPptViewShown("ppt", { id: "deck" })).toBe(true)
        expect(isPptViewShown("ppt", null)).toBe(false)
        expect(isPptViewShown("pdf", { id: "deck" })).toBe(false)
        expect(isPptViewShown(undefined, { id: "deck" })).toBe(false)
    })

    it("a laptop or desktop width gets the tablet layout, which mounts the PowerPoint view", () => {
        for (const width of [1000, 1280, 1366, 1920]) expect(remoteLayout(width)).toBe("tablet")
        expect(remoteLayout(TABLET_MIN_WIDTH - 1)).toBe("phone")
        expect(remoteLayout(390)).toBe("phone")

        // both layouts mount the view
        expect(fs.readFileSync("src/server/remote/components/tablet/layout/TabletRight.svelte", "utf8")).toContain("<PptControl")
        expect(fs.readFileSync("src/server/remote/components/pages/Slide.svelte", "utf8")).toContain("<PptControl")
        // Main switches on the shared width
        expect(fs.readFileSync("src/server/remote/components/Main.svelte", "utf8")).toContain("TABLET_MIN_WIDTH")
    })

    it("the deck view sends its own ppt_next and ppt_previous, never the generic next_slide", () => {
        const read = (file: string) => fs.readFileSync(file, "utf8")
        // the channel is built in pptStep.ts as API:ppt_<direction>
        expect(read("src/common/presentation/pptStep.ts")).toContain("API:ppt_${direction}")
        for (const file of ["src/server/remote/components/pages/PptControl.svelte", "src/server/remote/components/Main.svelte"]) expect(read(file)).toContain("remoteStep(")
        // the buttons of the deck view
        expect(read("src/server/remote/components/pages/PptControl.svelte")).not.toMatch(/API:(next|previous)_slide/)
        // the Controller maps Next and Previous to the deck's own steps while its state shows a deck
        const controller = read("src/server/controller/App.svelte")
        expect(controller).toContain("controllerStep(")
        expect(controller).toContain("presenterState?.ppt")
        // the generic API and the main keyboard keep next_slide
        const api = read("src/frontend/components/actions/api.ts")
        expect(api).toContain("next_slide: () => OutputHelper.advanceOutputs")
        expect(api).toContain("ppt_next: (data: { token?: string }) => OutputHelper.stepLiveDeck")
    })

    it("the Remote sends the token of the deck its view shows, and nothing without one", () => {
        // the view still shows deck A while deck B is live on the desktop: the step carries A's token
        const shownA = { id: "a.pptx", token: "tA", position: 1, slides: 3, title: "", notes: "" }
        expect(remoteStep("next", shownA)).toEqual({ channel: "API:ppt_next", data: { token: "tA" } })
        expect(remoteStep("previous", shownA)).toEqual({ channel: "API:ppt_previous", data: { token: "tA" } })
        expect(remoteStep("next", { ...shownA, token: undefined })).toBeNull()
        expect(remoteStep("next", null)).toBeNull()
    })

    it("the Controller sends the token of the deck its snapshot shows, and nothing without one", () => {
        expect(controllerStep("next", { token: "tA" })).toEqual({ id: "ppt_next", token: "tA" })
        expect(controllerStep("previous", { token: "tA" })).toEqual({ id: "ppt_previous", token: "tA" })
        expect(controllerStep("next", {})).toBeNull()
        expect(controllerStep("next", undefined)).toBeNull()
    })

    it("the views build their steps with these helpers, not with the live token", () => {
        const read = (file: string) => fs.readFileSync(file, "utf8")
        expect(read("src/server/remote/components/pages/PptControl.svelte")).toContain("remoteStep(")
        expect(read("src/server/remote/components/Main.svelte")).toContain("remoteStep(action, $pptState)")
        expect(read("src/server/controller/App.svelte")).toContain("controllerStep(")
        // Clear All cancels a booting or queued launch before it looks at what the outputs show
        const clear = read("src/frontend/components/output/clear.ts")
        expect(clear.indexOf("cancelPptLaunch()")).toBeGreaterThan(-1)
        expect(clear.indexOf("cancelPptLaunch()")).toBeLessThan(clear.indexOf("if (allCleared) return"))
    })
})
