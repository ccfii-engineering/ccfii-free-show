import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
    window: null as any,
    setOnTop: vi.fn()
}))

vi.mock("electron", () => ({ screen: { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }], getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) } }))
vi.mock("../..", () => ({ mainWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) }, toApp: vi.fn() }))
vi.mock("../OutputHelper", () => ({
    OutputHelper: {
        getOutput: () => ({ window: h.window }),
        setOutput: vi.fn(),
        Bounds: { updateBounds: vi.fn() },
        Lifecycle: { createOutput: vi.fn() }
    }
}))
vi.mock("./OutputBounds", () => ({ OutputBounds: { updateBounds: vi.fn(), disableWindowMoveListener: vi.fn() } }))
vi.mock("./OutputAlwaysOnTop", () => ({ setOutputAlwaysOnTop: (...args: any[]) => h.setOnTop(...args) }))

import { isOutputHandedOff, outputAlwaysOnTop, setOutputHandoff } from "./OutputHandoff"
import { OutputVisibility } from "./OutputVisibility"

const output = { id: "projector", alwaysOnTop: true, bounds: { x: 3840, y: 0, width: 1920, height: 1080 }, boundsLocked: true } as any

beforeEach(() => {
    h.setOnTop.mockClear()
    setOutputHandoff("projector", false)
    h.window = {
        isDestroyed: () => false,
        isAlwaysOnTop: () => false,
        isVisible: () => true,
        showInactive: vi.fn(),
        moveTop: vi.fn(),
        hide: vi.fn(),
        setKiosk: vi.fn()
    }
})

describe("output visibility during a PowerPoint handoff", () => {
    it("shows the output on top as configured when no deck is handed off", () => {
        OutputVisibility.toggleOutput(output, true, true)
        expect(h.setOnTop).toHaveBeenCalledWith(h.window, true)
        expect(h.window.moveTop).toHaveBeenCalled()
    })

    it("keeps the output below the deck while it is handed off, even when it is shown or toggled again", () => {
        setOutputHandoff("projector", true)
        expect(isOutputHandedOff("projector")).toBe(true)

        OutputVisibility.toggleOutput(output, true, true)
        OutputVisibility.toggleOutput(output, true, false)

        expect(h.setOnTop).not.toHaveBeenCalledWith(h.window, true)
        expect(h.window.moveTop).not.toHaveBeenCalled()
        // after the handoff the configured value applies again
        setOutputHandoff("projector", false)
        OutputVisibility.toggleOutput(output, true, true)
        expect(h.setOnTop).toHaveBeenCalledWith(h.window, true)
    })

    it("a window that is recreated during a handoff (for example by a transparency change) is created below the deck", () => {
        // the options the lifecycle gives a new output window
        expect(outputAlwaysOnTop("projector", true)).toBe(true)
        setOutputHandoff("projector", true)
        expect(outputAlwaysOnTop("projector", true)).toBe(false)
        expect(outputAlwaysOnTop("projector", undefined)).toBe(false)
        // after the handoff the configured value applies again (and a configured false stays false)
        setOutputHandoff("projector", false)
        expect(outputAlwaysOnTop("projector", true)).toBe(true)
        expect(outputAlwaysOnTop("projector", undefined)).toBe(true)
        expect(outputAlwaysOnTop("projector", false)).toBe(false)
    })
})
