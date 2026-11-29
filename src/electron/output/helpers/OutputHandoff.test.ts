import fs from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ setOnTop: vi.fn() }))
vi.mock("./OutputAlwaysOnTop", () => ({ setOutputAlwaysOnTop: (...args: any[]) => h.setOnTop(...args) }))

import { applyOutputTopmost, endOutputHandoff, isOutputHandedOff, moveOutputToFront, outputAlwaysOnTop, setOutputHandoff, showOutputWindow } from "./OutputHandoff"

function fakeWindow() {
    return { isDestroyed: () => false, showInactive: vi.fn(), moveTop: vi.fn() } as any
}
const onTop = () => h.setOnTop.mock.calls.map((call) => call[1])

beforeEach(() => {
    h.setOnTop.mockClear()
    setOutputHandoff("projector", false)
})

describe("topmost state of an output window during a handoff", () => {
    it("a window that was created hidden before the launch and is shown for the first time during the handoff stays below the deck", () => {
        const window = fakeWindow()
        // the "show" listener of a window created with alwaysOnTop true
        setOutputHandoff("projector", true)
        applyOutputTopmost(window, "projector", true)

        expect(onTop()).toEqual([false])
        expect(window.moveTop).not.toHaveBeenCalled()
    })

    it("showing the output, and a recreate, never raise it above the deck", () => {
        const window = fakeWindow()
        setOutputHandoff("projector", true)

        showOutputWindow(window, "projector", true)
        expect(window.showInactive).toHaveBeenCalled()
        expect(window.moveTop).not.toHaveBeenCalled()
        expect(onTop()).not.toContain(true)

        // the options a recreated window gets
        expect(outputAlwaysOnTop("projector", true)).toBe(false)
        moveOutputToFront(window, "projector")
        expect(window.moveTop).not.toHaveBeenCalled()
    })

    it("a settings toggle during the handoff changes nothing on screen and the end of the handoff applies the new value", () => {
        const window = fakeWindow()
        setOutputHandoff("projector", true)

        // the operator turns "always on top" off, then on, then off again in the settings
        applyOutputTopmost(window, "projector", false)
        applyOutputTopmost(window, "projector", true)
        applyOutputTopmost(window, "projector", false)
        expect(onTop()).not.toContain(true)

        expect(isOutputHandedOff("projector")).toBe(true)
        // the restore reads the latest configured value
        expect(endOutputHandoff("projector")).toBe(false)
        expect(isOutputHandedOff("projector")).toBe(false)
        applyOutputTopmost(window, "projector", false)
        expect(onTop().at(-1)).toBe(false)
    })

    it("an output configured off at launch that is switched on mid-deck stays below, and is on after the deck", () => {
        const window = fakeWindow()
        // enrolled with the value it had at launch: off
        setOutputHandoff("projector", true, false)

        applyOutputTopmost(window, "projector", true)
        expect(onTop()).not.toContain(true)

        expect(endOutputHandoff("projector")).toBe(true)
        applyOutputTopmost(window, "projector", true)
        expect(onTop().at(-1)).toBe(true)
    })

    it("an output enrolled configured off and left alone goes back to off, not on", () => {
        setOutputHandoff("projector", true, false)
        expect(endOutputHandoff("projector")).toBe(false)
    })

    it("without a change during the handoff the restore has no value of its own (the caller puts the output back on top)", () => {
        setOutputHandoff("projector", true)
        expect(endOutputHandoff("projector")).toBeUndefined()
    })

    it("applies the configured value and raises as before when nothing is handed off", () => {
        const window = fakeWindow()
        showOutputWindow(window, "projector", true)
        expect(onTop()).toEqual([true])
        expect(window.moveTop).toHaveBeenCalled()

        moveOutputToFront(window, "projector")
        expect(window.moveTop).toHaveBeenCalledTimes(2)
        expect(outputAlwaysOnTop("projector", undefined)).toBe(true)
        expect(outputAlwaysOnTop("projector", false)).toBe(false)
    })
})

// Every change of an output window's topmost state goes through OutputHandoff.ts: no other file may call these directly.
describe("topmost routes", () => {
    const root = path.resolve(__dirname, "../..")

    function sources(dir: string): string[] {
        return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) return sources(full)
            return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : []
        })
    }
    const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
    const files = sources(root).map((file) => ({ name: path.relative(root, file).replace(/\\/g, "/"), text: strip(fs.readFileSync(file, "utf8")) }))
    const calling = (pattern: RegExp) => files.filter((file) => pattern.test(file.text)).map((file) => file.name)

    it("moveTop is called only in OutputHandoff.ts", () => {
        expect(calling(/\.moveTop\(/)).toEqual(["output/helpers/OutputHandoff.ts"])
    })

    it("setAlwaysOnTop is called only by the one low level setter", () => {
        expect(calling(/\.setAlwaysOnTop\(/)).toEqual(["output/helpers/OutputAlwaysOnTop.ts"])
    })

    it("the low level setter is used only by OutputHandoff.ts", () => {
        expect(calling(/setOutputAlwaysOnTop\(/).sort()).toEqual(["output/helpers/OutputAlwaysOnTop.ts", "output/helpers/OutputHandoff.ts"])
    })

    it("output windows are shown only through OutputHandoff.ts (the legacy preview window is the one exception)", () => {
        const users = files.filter((file) => /\.showInactive\(/.test(file.text) && !file.text.split("\n").every((line) => !/\.showInactive\(/.test(line) || /previewWindow/.test(line)))
        expect(users.map((file) => file.name)).toEqual(["output/helpers/OutputHandoff.ts"])
    })

    it("an output window gets its alwaysOnTop option only from outputAlwaysOnTop()", () => {
        // the shared option objects are windowOptions.ts (the lifecycle overrides alwaysOnTop for outputs)
        const lifecycle = files.find((file) => file.name === "output/helpers/OutputLifecycle.ts")!
        const options = lifecycle.text.match(/alwaysOnTop:\s*[^,}]+/g) || []
        expect(options.length).toBeGreaterThan(0)
        expect(options.every((option) => option.includes("outputAlwaysOnTop("))).toBe(true)
    })
})
