import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { clearDisplayState, readDisplayState, recoverDisplay, saveDisplayState } from "./displayRecovery"

describe("display recovery", () => {
    let root = ""
    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "freeshow-display-test-"))
    })
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

    it("restores the user's original screen from a file left by a crash, then removes the file", async () => {
        const file = path.join(root, "a", "ppt-display.json")
        await saveDisplayState(file, { original: "\\\\.\\DISPLAY1" })
        const restore = vi.fn(async () => {})

        expect(await recoverDisplay(file, restore)).toBe(true)
        expect(restore).toHaveBeenCalledWith("\\\\.\\DISPLAY1")
        expect(fs.existsSync(file)).toBe(false)
    })

    it("restores 'no value' when the user had none", async () => {
        const file = path.join(root, "b.json")
        await saveDisplayState(file, { original: null })
        const restore = vi.fn(async () => {})
        await recoverDisplay(file, restore)
        expect(restore).toHaveBeenCalledWith(null)
    })

    it("does nothing without a file, and survives a failing restore and a broken file", async () => {
        const restore = vi.fn(async () => {})
        expect(await recoverDisplay(path.join(root, "none.json"), restore)).toBe(false)
        expect(restore).not.toHaveBeenCalled()

        const broken = path.join(root, "broken.json")
        fs.writeFileSync(broken, "not json")
        expect(await recoverDisplay(broken, restore)).toBe(false)

        const file = path.join(root, "c.json")
        await saveDisplayState(file, { original: "x" })
        await recoverDisplay(file, async () => {
            throw new Error("boom")
        })
        expect(fs.existsSync(file)).toBe(false)
        expect(await readDisplayState(file)).toBeNull()
        await clearDisplayState(file)
    })
})
