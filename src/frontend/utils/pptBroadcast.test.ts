import { beforeEach, describe, expect, it, vi } from "vitest"

const first = vi.hoisted(() => ({ id: "o1" }))
const ipc = vi.hoisted(() => ({ requestMainResult: vi.fn() }))
vi.mock("../IPC/main", () => ({ requestMainResult: (...args: any[]) => ipc.requestMainResult(...args) }))
vi.mock("../components/helpers/output", () => ({ getFirstOutput: () => ({ id: first.id }) }))
import { setOutputs } from "../outputState/outputs.svelte"
import { connections, presentationData, remotePassword, stageShows } from "../stores"
import { resolveStageOutputId } from "./stageOutput"
import { pptStateForStageLayout, sendPptImages, sendPptStateToAuthorized, sendPptStateToStageConnection } from "./pptBroadcast"

const send = vi.fn()

beforeEach(() => {
    send.mockReset()
    ;(globalThis as any).window = { api: { send } }
    remotePassword.set("secret")
    first.id = "o1"
    setOutputs({ o1: { id: "o1", enabled: true, out: { slide: { type: "ppt", id: "deck.pptx", launchToken: "t1" } } }, o2: { id: "o2", enabled: true, out: {} } } as never)
    stageShows.set({
        speaker: { name: "Speaker", password: "pw", settings: { output: "o1" }, items: { notes: { type: "slide_notes", enabled: true }, number: { type: "slide_tracker", enabled: true } } },
        lobby: { name: "Lobby", settings: { output: "o1" }, items: { clock: { type: "clock", enabled: true }, text: { type: "slide_text", enabled: true } } },
        blank: { name: "Blank", settings: { output: "o1" }, items: { clock: { type: "clock", enabled: true } } },
        other: { name: "Other output", settings: { output: "o2" }, items: { notes: { type: "slide_notes", enabled: true } } }
    } as never)
    presentationData.set({ id: "deck.pptx", token: "t1", stat: { state: "viewing", position: 1, slides: 2 }, info: { titles: ["T"], notes: ["private note"] } })
})

describe("PPT_STATE broadcast", () => {
    it("reaches only Remote clients that entered and Stage clients that opened a layout", () => {
        connections.set({
            REMOTE: { entered: { entered: true }, waiting: { entered: false }, fresh: {} },
            STAGE: { layout: { active: "speaker" }, noLayout: {}, passwordPending: { active: "" } }
        } as never)

        sendPptStateToAuthorized()

        const targets = send.mock.calls.map((c) => `${c[0]}:${c[1].id}`).sort()
        expect(targets).toEqual(["REMOTE:entered", "STAGE:layout"])
        expect(send.mock.calls.every((c) => c[1].channel === "PPT_STATE" && c[1].data.notes === "private note")).toBe(true)
    })

    it("never sends a broadcast without a connection id", () => {
        connections.set({ REMOTE: {}, STAGE: {} } as never)
        sendPptStateToAuthorized()
        expect(send).not.toHaveBeenCalled()
    })

    it("gives a lobby layout without a notes item the title and number but never the notes", () => {
        connections.set({ STAGE: { lobby: { active: "lobby" } } } as never)
        sendPptStateToAuthorized()

        expect(send).toHaveBeenCalledTimes(1)
        expect(send.mock.calls[0][1].data).toMatchObject({ title: "T", position: 1, notes: "" })
        expect(JSON.stringify(send.mock.calls)).not.toContain("private note")
    })

    it("sends nothing to a layout that shows no slide items, and clears it", () => {
        connections.set({ STAGE: { blank: { active: "blank" } } } as never)
        sendPptStateToAuthorized()
        expect(send.mock.calls[0][1].data).toBeNull()
    })

    it("sends no notes to a layout that follows another output than the one the deck is on", () => {
        connections.set({ STAGE: { other: { active: "other" } } } as never)
        sendPptStateToAuthorized()
        sendPptStateToStageConnection("other")

        expect(send.mock.calls.every((c) => c[1].data === null)).toBe(true)
        expect(JSON.stringify(send.mock.calls)).not.toContain("private note")
    })

    it("does not send a password protected speaker layout anything before its password was accepted", () => {
        // the password check has not passed: no active layout on the connection
        connections.set({ STAGE: { speaker: {} } } as never)
        sendPptStateToAuthorized()
        sendPptStateToStageConnection("speaker")
        expect(send).not.toHaveBeenCalled()

        // after the check the speaker layout gets the notes
        connections.set({ STAGE: { speaker: { active: "speaker" } } } as never)
        sendPptStateToStageConnection("speaker")
        expect(send.mock.calls[0][1].data.notes).toBe("private note")
    })

    it("applies the same rule at the pure level", () => {
        const state = { id: "d", position: 1, slides: 2, title: "T", notes: "n" }
        const notesLayout = { items: { a: { type: "slide_notes" } } }
        expect(pptStateForStageLayout(state, notesLayout, "o1", "o1")).toEqual(state)
        expect(pptStateForStageLayout(state, notesLayout, "o1", "o2")).toBeNull()
        expect(pptStateForStageLayout(state, { items: { a: { type: "slide_notes", enabled: false } } }, "o1", "o1")).toBeNull()
        expect(pptStateForStageLayout(null, notesLayout, "o1", "o1")).toBeNull()
    })

    it("resolves a layout's output by id exactly like the Stage renderer, not by sort order", () => {
        // ids sort one way, names the other: the first output (by name) is "zz", and "aa" comes first by id
        const outs = { aa: { id: "aa", name: "Z last" }, zz: { id: "zz", name: "A first" } }
        expect(resolveStageOutputId({ settings: {} }, outs, "zz")).toBe("zz")
        expect(resolveStageOutputId({ settings: { output: "aa" } }, outs, "zz")).toBe("aa")
        expect(resolveStageOutputId({ settings: { output: "gone" } }, outs, "zz")).toBe("zz")
    })

    it("a default layout follows the first output by name: the deck on another output sends it nothing", () => {
        setOutputs({ aa: { id: "aa", enabled: true, name: "Z last", out: { slide: { type: "ppt", id: "deck.pptx", launchToken: "t1" } } }, zz: { id: "zz", enabled: true, name: "A first", out: {} } } as never)
        first.id = "zz"
        stageShows.set({ lobby: { name: "Lobby", settings: {}, items: { notes: { type: "slide_notes", enabled: true } } } } as never)
        connections.set({ STAGE: { lobby: { active: "lobby" } } } as never)

        sendPptStateToAuthorized()
        expect(send.mock.calls[0][1].data).toBeNull()

        // the deck on the first output reaches it
        setOutputs({ aa: { id: "aa", enabled: true, name: "Z last", out: {} }, zz: { id: "zz", enabled: true, name: "A first", out: { slide: { type: "ppt", id: "deck.pptx", launchToken: "t1" } } } } as never)
        send.mockClear()
        sendPptStateToAuthorized()
        expect(send.mock.calls[0][1].data.notes).toBe("private note")
    })

    it("sends nothing to a layout whose output is disabled or shows an old slide of an earlier launch", () => {
        // output A (disabled) kept the ppt slide of an old launch, the same file was restarted and now runs on B
        stageShows.set({
            onA: { name: "A", settings: { output: "a" }, items: { notes: { type: "slide_notes", enabled: true } } },
            onB: { name: "B", settings: { output: "b" }, items: { notes: { type: "slide_notes", enabled: true } } }
        } as never)
        setOutputs({
            a: { id: "a", enabled: false, name: "A", out: { slide: { type: "ppt", id: "deck.pptx", launchToken: "old" } } },
            b: { id: "b", enabled: true, name: "B", out: { slide: { type: "ppt", id: "deck.pptx", launchToken: "t1" } } }
        } as never)
        connections.set({ STAGE: { a: { active: "onA" }, b: { active: "onB" } } } as never)

        sendPptStateToAuthorized()
        const byId = Object.fromEntries(send.mock.calls.map((c) => [c[1].id, c[1].data]))
        expect(byId.a).toBeNull()
        expect(byId.b?.notes).toBe("private note")

        // an old slide of an earlier launch (other token) on an enabled output gets nothing either
        send.mockClear()
        setOutputs({ a: { id: "a", enabled: true, name: "A", out: { slide: { type: "ppt", id: "deck.pptx", launchToken: "old" } } }, b: { id: "b", enabled: true, name: "B", out: {} } } as never)
        sendPptStateToAuthorized()
        expect(send.mock.calls.every((c) => c[1].data === null)).toBe(true)
    })

    describe("slide pictures", () => {
        const withImages = (extra: any = {}) => presentationData.set({ id: "deck.pptx", token: "t1", stat: { state: "viewing", position: 2, slides: 4 }, info: { titles: ["a", "b"], notes: ["x", "y"] }, images: { current: "/tmp/freeshow-ppt/images-t1/slide-2.png", next: "/tmp/freeshow-ppt/images-t1/slide-3.png" }, ...extra })

        beforeEach(() => {
            ipc.requestMainResult.mockReset()
            ipc.requestMainResult.mockImplementation(async (_channel: string, data: { path: string }) => ({ status: "success", data: "data:" + data.path }))
            withImages()
        })

        it("sends the pictures only to Remote connections that entered and Controller connections that subscribed", async () => {
            connections.set({
                REMOTE: { entered: { entered: true }, waiting: { entered: false }, fresh: {} },
                CONTROLLER: { presenter: { presenter: true }, plain: {} }
            } as never)

            await sendPptImages()

            const targets = send.mock.calls.map((c) => `${c[0]}:${c[1].id}`).sort()
            expect(targets).toEqual(["CONTROLLER:presenter", "REMOTE:entered"])
            expect(send.mock.calls[0][1]).toMatchObject({ channel: "PPT_IMAGES", data: { id: "deck.pptx", position: 2, current: "data:/tmp/freeshow-ppt/images-t1/slide-2.png", next: "data:/tmp/freeshow-ppt/images-t1/slide-3.png" } })
        })

        it("never reads or sends a picture when nobody is authorized", async () => {
            connections.set({ REMOTE: { waiting: { entered: false } }, CONTROLLER: { plain: {} } } as never)
            await sendPptImages()
            expect(send).not.toHaveBeenCalled()
            expect(ipc.requestMainResult).not.toHaveBeenCalled()
        })

        it("sends again only when the pictures or the position change, and a new connection gets them once", async () => {
            connections.set({ REMOTE: { a: { entered: true } } } as never)
            await sendPptImages()
            await sendPptImages()
            expect(send).toHaveBeenCalledTimes(1)

            withImages({ stat: { state: "viewing", position: 3, slides: 4 }, images: { current: "/tmp/freeshow-ppt/images-t1/slide-3.png", next: null } })
            await sendPptImages()
            expect(send).toHaveBeenCalledTimes(2)
            expect(send.mock.calls[1][1].data).toMatchObject({ position: 3, current: "data:/tmp/freeshow-ppt/images-t1/slide-3.png", next: null })

            connections.set({ REMOTE: { a: { entered: true }, b: { entered: true } } } as never)
            await sendPptImages({ client: "REMOTE", id: "b" })
            expect(send).toHaveBeenCalledTimes(3)
            expect(send.mock.calls[2][1].id).toBe("b")
        })

        it("clears the pictures at the end screen and when the deck is gone", async () => {
            connections.set({ REMOTE: { a: { entered: true } } } as never)
            await sendPptImages()

            withImages({ stat: { state: "viewing", position: null, slides: 4 } })
            await sendPptImages()
            expect(send.mock.calls[1][1].data).toBeNull()

            presentationData.set({})
            await sendPptImages()
            expect(send.mock.calls[2][1].data).toBeNull()
            await sendPptImages()
            expect(send.mock.calls.length).toBe(3)
        })
    })
})
