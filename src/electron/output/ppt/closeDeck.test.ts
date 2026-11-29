import { describe, expect, it, vi } from "vitest"
import { closeDeck } from "./closeDeck"

function fakeExec(error: Error | null = null) {
    return vi.fn((_file: string, _args: string[], callback: (error: Error | null) => void) => callback(error)) as any
}

describe("closeDeck", () => {
    it("runs osascript directly with `saving no` and the exact path as an argument", async () => {
        const run = fakeExec()
        await closeDeck("powerpoint", "/Users/me/Deck.pptx", "darwin", run)

        expect(run).toHaveBeenCalledTimes(1)
        const [file, args] = run.mock.calls[0]
        expect(file).toBe("osascript")
        expect(args[0]).toBe("-e")
        expect(args[1]).toContain("saving no")
        expect(args[1]).not.toContain("saving yes")
        expect(args[1]).toContain("Microsoft PowerPoint")
        expect(args[2]).toBe("/Users/me/Deck.pptx")
        // no shell options, and the path never appears in the script text
        expect(run.mock.calls[0]).toHaveLength(3)
        expect(args[1]).not.toContain("/Users/me")
    })

    it("passes a path with quotes and an apostrophe untouched", async () => {
        const run = fakeExec()
        const deck = `/Users/tito/Tito's "Pastor's Deck.pptx"`
        await closeDeck("powerpoint", deck, "darwin", run)

        const args = run.mock.calls[0][1]
        expect(args[2]).toBe(deck)
        expect(args[1]).not.toContain("Pastor")
    })

    it("uses the Keynote script with `saving no` for Keynote", async () => {
        const run = fakeExec()
        await closeDeck("keynote", "/Users/me/Deck.key", "darwin", run)

        const args = run.mock.calls[0][1]
        expect(args[1]).toContain('application "Keynote"')
        expect(args[1]).toContain("saving no")
        expect(args[2]).toBe("/Users/me/Deck.key")
    })

    it("does nothing on Windows and for a relative or empty path", async () => {
        const run = fakeExec()
        await closeDeck("powerpoint", "C:\\decks\\deck.pptx", "win32", run)
        await closeDeck("powerpoint", "relative/deck.pptx", "darwin", run)
        await closeDeck("powerpoint", "", "darwin", run)
        expect(run).not.toHaveBeenCalled()
    })

    it("rejects when osascript fails", async () => {
        await expect(closeDeck("powerpoint", "/Users/me/Deck.pptx", "darwin", fakeExec(new Error("boom")))).rejects.toThrow("boom")
    })
})
