import { describe, expect, it } from "vitest"
import { chooseProjector, type ProjectorDeps, type Rect } from "./projector"

// three displays in a row like the service PC: operator (1), OBS (2), projector (3), 1920 wide each
const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
    { id: 3, bounds: { x: 3840, y: 0, width: 1920, height: 1080 } }
]
const center = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })

function deps(outputs: Record<string, Rect>, mainBounds: Rect | null = { x: 100, y: 100, width: 1200, height: 800 }): ProjectorDeps {
    return {
        getDisplayMatching: (rect) => {
            const point = center(rect)
            return displays.find((display) => point.x >= display.bounds.x && point.x < display.bounds.x + display.bounds.width) || displays[0]
        },
        dipToScreenRect: (rect) => ({ x: rect.x * 2, y: rect.y * 2, width: rect.width * 2, height: rect.height * 2 }),
        outputs: Object.entries(outputs).map(([id, bounds]) => ({ id, window: { getBounds: () => bounds } })),
        mainBounds
    }
}

describe("chooseProjector", () => {
    it("picks the display of the output window (the projector), in physical pixels", () => {
        const choice = chooseProjector("out", deps({ out: { x: 3840, y: 0, width: 1920, height: 1080 } }))
        expect(choice).toMatchObject({ ok: true, displayId: 3, outputIds: ["out"], rect: { x: 7680, y: 0, width: 3840, height: 2160 } })
    })

    it("uses the first output when no id is given and lists every output on that display", () => {
        const choice = chooseProjector(undefined, deps({ a: { x: 3900, y: 0, width: 800, height: 600 }, b: { x: 4800, y: 0, width: 800, height: 600 }, c: { x: 1920, y: 0, width: 1920, height: 1080 } }))
        expect(choice).toMatchObject({ ok: true, displayId: 3, outputIds: ["a", "b"] })
    })

    it("never uses the operator's display", () => {
        const choice = chooseProjector("out", deps({ out: { x: 0, y: 0, width: 1920, height: 1080 } }))
        expect(choice.ok).toBe(false)
    })

    it("does not start without an output window", () => {
        expect(chooseProjector("out", deps({})).ok).toBe(false)
    })

    it("works when the main window is unknown", () => {
        expect(chooseProjector("out", deps({ out: { x: 1920, y: 0, width: 1920, height: 1080 } }, null))).toMatchObject({ ok: true, displayId: 2 })
    })

    it("names why it cannot place the show", () => {
        expect(chooseProjector("out", deps({ out: { x: 0, y: 0, width: 1920, height: 1080 } }))).toMatchObject({ ok: false, code: "same-display" })
        expect(chooseProjector("out", deps({}))).toMatchObject({ ok: false, code: "no-output" })
    })

    it("keeps the show on the only display (macOS with one screen) instead of refusing", () => {
        const single = { ...deps({ out: { x: 0, y: 0, width: 1920, height: 1080 } }), displayCount: 1 }
        expect(chooseProjector("out", single)).toMatchObject({ ok: true, displayId: 1 })
        expect(chooseProjector("out", { ...single, displayCount: 2 }).ok).toBe(false)
    })
})
