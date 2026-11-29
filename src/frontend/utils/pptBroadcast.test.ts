import { beforeEach, describe, expect, it, vi } from "vitest"
import { connections, presentationData, remotePassword } from "../stores"
import { sendPptStateToAuthorized } from "./pptBroadcast"

const send = vi.fn()

beforeEach(() => {
    send.mockReset()
    ;(globalThis as any).window = { api: { send } }
    remotePassword.set("secret")
    presentationData.set({ id: "deck.pptx", stat: { state: "viewing", position: 1, slides: 2 }, info: { titles: ["T"], notes: ["private note"] } })
})

describe("PPT_STATE broadcast", () => {
    it("reaches only Remote clients that entered and Stage clients that opened a layout", () => {
        connections.set({
            REMOTE: { entered: { entered: true }, waiting: { entered: false }, fresh: {} },
            STAGE: { layout: { active: "stage1" }, noLayout: {}, passwordPending: { active: "" } }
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
})
