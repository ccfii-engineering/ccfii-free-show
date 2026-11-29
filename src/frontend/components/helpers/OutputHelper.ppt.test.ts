import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ activeIds: [] as string[], sendMain: vi.fn(), setOutput: vi.fn(), updateOut: vi.fn(), openProjectItem: vi.fn() }))

vi.mock("../../audio/audioPlayer", () => ({ AudioPlayer: { getAllPlaying: vi.fn(() => []) } }))
vi.mock("../../IPC/main", () => ({ sendMain: mocks.sendMain }))
vi.mock("../../utils/shortcuts", () => ({ playFolder: vi.fn(), togglePlayingMedia: vi.fn() }))
vi.mock("../../utils/language", () => ({ translateText: (key: string) => key }))
vi.mock("../show/project", () => ({ openProjectItem: mocks.openProjectItem }))
vi.mock("./output", () => ({ getAllActiveOutputIds: () => mocks.activeIds, setOutput: mocks.setOutput }))
vi.mock("./showActions", () => ({ checkActionTrigger: vi.fn(), getFewestOutputLines: vi.fn(() => 0), getItemWithMostLines: vi.fn(() => 0), playPdf: vi.fn(), updateOut: mocks.updateOut }))
vi.mock("../actions/actions", () => ({ runActionId: vi.fn() }))

import { setOutputs } from "../../outputState/outputs.svelte"
import { activeFocus, activeProject, activeShow, focusMode, outLocked, outputSlideCache, presentationData, projects } from "../../stores"
import { OutputHelper } from "./OutputHelper"

describe("PowerPoint controller steps through OutputHelper", () => {
    beforeEach(() => {
        mocks.sendMain.mockClear()
        mocks.openProjectItem.mockClear()
        // the active item is cached for 50 ms
        ;(OutputHelper as any).currentActiveShow = { time: 0, show: null }
        ;(globalThis as any).document = { activeElement: null }
        setOutputs({ output: { id: "output", name: "Main", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: { slide: { type: "ppt", id: "deck.pptx", name: "Deck" } } } } as any)
        projects.set({ project: { name: "Project", shows: [{ id: "deck.pptx", type: "ppt" }] } } as any)
        activeProject.set("project")
        activeFocus.set(null as any)
        focusMode.set(false)
        outLocked.set(false)
        presentationData.set({ id: "deck.pptx", stat: { state: "viewing", position: 1, slides: 3 }, info: {} })
        activeShow.set({ id: "deck.pptx", type: "ppt" } as any)
    })

    it("sends next to the running deck when it is the active item", () => {
        OutputHelper.advanceOutput("output", " ")
        expect(mocks.sendMain).toHaveBeenCalledWith("PRESENTATION_CONTROL", { action: "next" })
    })

    it("does not take over when the deck state was cleared", () => {
        presentationData.set({})
        OutputHelper.advanceOutput("output", " ")
        expect(mocks.sendMain).not.toHaveBeenCalled()
    })

    it("does not take over when another item is active", () => {
        activeShow.set({ id: "song", type: "show" } as any)
        OutputHelper.advanceOutput("output", "ArrowRight")
        expect(mocks.sendMain).not.toHaveBeenCalled()
    })

    it("does not take over when the slideshow is only being edited", () => {
        presentationData.set({ id: "deck.pptx", stat: { state: "editing", position: 1, slides: 3 }, info: {} })
        OutputHelper.advanceOutput("output", " ")
        expect(mocks.sendMain).not.toHaveBeenCalled()
    })

    it("does not step a deck from a cached slide after the output was cleared", () => {
        setOutputs({ output: { id: "output", name: "Main", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: {} } } as any)
        outputSlideCache.set({ output: { type: "ppt", id: "deck.pptx", name: "Deck" } } as any)
        OutputHelper.advanceOutput("output", " ")
        outputSlideCache.set({})
        expect(mocks.sendMain).not.toHaveBeenCalled()
    })

    it("steps once for a held key (repeat events are ignored)", () => {
        OutputHelper.advanceOutput("output", " ")
        OutputHelper.advanceOutput("output", " ", { repeat: true })
        OutputHelper.advanceOutput("output", " ", { repeat: true })
        expect(mocks.sendMain).toHaveBeenCalledTimes(1)
    })

    it("moves on to the next project item when the selected deck is not live (after Clear)", () => {
        // the output was cleared: the deck is selected, nothing is playing
        setOutputs({ output: { id: "output", name: "Main", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: {} } } as any)
        presentationData.set({})
        projects.set({
            project: {
                name: "Project",
                shows: [
                    { id: "deck.pptx", type: "ppt" },
                    { id: "song", type: "show" }
                ]
            }
        } as any)
        activeShow.set({ id: "deck.pptx", type: "ppt", index: 0 } as any)

        OutputHelper.advanceOutput("output", "PageDown")

        expect(mocks.sendMain).not.toHaveBeenCalled()
        expect(mocks.openProjectItem).toHaveBeenCalledWith("project", 1)
    })

    it("goes back to the previous project item from a deck that is not live", () => {
        setOutputs({ output: { id: "output", name: "Main", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: {} } } as any)
        presentationData.set({})
        projects.set({
            project: {
                name: "Project",
                shows: [
                    { id: "song", type: "show" },
                    { id: "deck.pptx", type: "ppt" }
                ]
            }
        } as any)
        activeShow.set({ id: "deck.pptx", type: "ppt", index: 1 } as any)

        OutputHelper.advanceOutput("output", "PageUp")

        expect(mocks.openProjectItem).toHaveBeenCalledWith("project", 0)
    })

    describe("the deck view's own Next and Previous (ppt_next / ppt_previous)", () => {
        const deckOutput = { id: "output", name: "Main", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: { slide: { type: "ppt", id: "deck.pptx", name: "Deck", launchToken: "t1" } } }

        beforeEach(() => {
            mocks.activeIds = ["output"]
            presentationData.set({ id: "deck.pptx", token: "t1", stat: { state: "viewing", position: 1, slides: 3 }, info: {} })
            projects.set({
                project: {
                    name: "Project",
                    shows: [
                        { id: "deck.pptx", type: "ppt" },
                        { id: "hymn", type: "show" }
                    ]
                }
            } as any)
            // the operator selected the next hymn to prepare it
            activeShow.set({ id: "hymn", type: "show", index: 1 } as any)
            ;(OutputHelper as any).currentActiveShow = { time: 0, show: null }
            setOutputs({ output: deckOutput } as any)
        })

        it("sends the launch token with every step, so a step for another launch can be dropped", () => {
            OutputHelper.stepLiveDeck("next", "t1")
            expect(mocks.sendMain).toHaveBeenCalledWith("PRESENTATION_CONTROL", { action: "next", token: "t1" })
        })

        it("steps the live deck once while a hymn is selected, and the projector and the project stay untouched", () => {
            expect(OutputHelper.stepLiveDeck("next", "t1")).toBe(true)
            expect(OutputHelper.stepLiveDeck("previous", "t1")).toBe(true)

            expect(mocks.sendMain.mock.calls).toEqual([
                ["PRESENTATION_CONTROL", { action: "next", token: "t1" }],
                ["PRESENTATION_CONTROL", { action: "previous", token: "t1" }]
            ])
            expect(mocks.openProjectItem).not.toHaveBeenCalled()
            expect(mocks.setOutput).not.toHaveBeenCalled()
        })

        it("passes the token of the deck the view shows unchanged, never the live one, and drops a step without a token", () => {
            // the view shows deck A (token "tA") while deck B (token "t1") is live
            expect(OutputHelper.stepLiveDeck("next", "tA")).toBe(true)
            expect(mocks.sendMain).toHaveBeenCalledWith("PRESENTATION_CONTROL", { action: "next", token: "tA" })
            expect(mocks.sendMain).not.toHaveBeenCalledWith("PRESENTATION_CONTROL", { action: "next", token: "t1" })

            mocks.sendMain.mockClear()
            expect(OutputHelper.stepLiveDeck("next")).toBe(false)
            expect(mocks.sendMain).not.toHaveBeenCalled()
        })

        it("does nothing at all when no deck is live: no project fallback", () => {
            presentationData.set({})
            expect(OutputHelper.stepLiveDeck("next", "t1")).toBe(false)

            // also for a deck of another launch, an editing show and a locked output
            presentationData.set({ id: "deck.pptx", token: "old", stat: { state: "viewing", position: 1, slides: 3 }, info: {} })
            expect(OutputHelper.stepLiveDeck("next", "t1")).toBe(false)
            presentationData.set({ id: "deck.pptx", token: "t1", stat: { state: "editing", position: 1, slides: 3 }, info: {} })
            expect(OutputHelper.stepLiveDeck("next", "t1")).toBe(false)

            expect(mocks.sendMain).not.toHaveBeenCalled()
            expect(mocks.openProjectItem).not.toHaveBeenCalled()
            expect(mocks.setOutput).not.toHaveBeenCalled()
        })

        it("the main keyboard Next keeps the existing rule: the selected item decides, so it does not step the deck", () => {
            OutputHelper.advanceOutputs("next")
            expect(mocks.sendMain.mock.calls.filter((call) => call[0] === "PRESENTATION_CONTROL")).toEqual([])
        })
    })

    describe("two active outputs", () => {
        const blank = { id: "other", name: "Second", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: {} }
        const projector = { id: "output", name: "Main", enabled: true, active: true, color: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, screen: null, out: { slide: { type: "ppt", id: "deck.pptx", name: "Deck" } } }

        beforeEach(() => {
            mocks.activeIds = ["other", "output"]
            projects.set({
                project: {
                    name: "Project",
                    shows: [
                        { id: "deck.pptx", type: "ppt" },
                        { id: "hymn", type: "show" }
                    ]
                }
            } as any)
            activeShow.set({ id: "deck.pptx", type: "ppt", index: 0 } as any)
            ;(OutputHelper as any).currentActiveShow = { time: 0, show: null }
        })

        it("one Next steps the deck once and leaves the project selection alone, even with a blank second output first", () => {
            setOutputs({ other: blank, output: projector } as any)
            OutputHelper.advanceOutputs("next")

            expect(mocks.sendMain.mock.calls.filter((call) => call[0] === "PRESENTATION_CONTROL")).toEqual([["PRESENTATION_CONTROL", { action: "next" }]])
            expect(mocks.openProjectItem).not.toHaveBeenCalled()
        })

        it("also for the keyboard path and for Previous", () => {
            setOutputs({ other: blank, output: projector } as any)
            OutputHelper.advanceOutputs({ key: "PageUp", altKey: false, repeat: false } as any)
            expect(mocks.sendMain).toHaveBeenCalledWith("PRESENTATION_CONTROL", { action: "previous" })
            expect(mocks.openProjectItem).not.toHaveBeenCalled()
        })

        it("Next with no live deck advances the project as before", () => {
            presentationData.set({})
            setOutputs({ other: blank, output: { ...projector, out: {} } } as any)
            OutputHelper.advanceOutputs("next")

            expect(mocks.sendMain).not.toHaveBeenCalled()
            expect(mocks.openProjectItem).toHaveBeenCalledWith("project", 1)
        })
    })
})
