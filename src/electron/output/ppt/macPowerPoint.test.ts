import { describe, expect, it, vi } from "vitest"
import { MacPowerPoint } from "./macPowerPoint"

// the fake osascript records the call and answers with the script's JSON result
function fakeExec(reply: (args: string[]) => string | Error) {
    return vi.fn((_file: string, args: string[], _options: any, callback: (error: Error | null, stdout?: string) => void) => {
        const result = reply(args)
        if (result instanceof Error) callback(result)
        else callback(null, result + "\n")
    }) as any
}
const ok = (response: any) => JSON.stringify({ response })
const chars = (...codes: number[]) => String.fromCodePoint(...codes)

describe("MacPowerPoint", () => {
    it("runs every command as its own osascript call with the path as an argument and a timeout", async () => {
        const exec = fakeExec(() => ok("ok"))
        const mac = new MacPowerPoint(exec)
        const deck = `/Users/tito/Tito's "Pastor's Deck" (FreeShow t1).pptx`

        await mac.open(deck)
        await mac.start()

        const [openCall, startCall] = exec.mock.calls
        expect(openCall[0]).toBe("osascript")
        expect(openCall[1].slice(0, 2)).toEqual(["-l", "JavaScript"])
        expect(openCall[1][3]).toContain("Finder")
        expect(openCall[1][3]).toContain("Path(target)")
        expect(openCall[1][4]).toBe(deck)
        expect(openCall[1][3]).not.toContain("Pastor")
        expect(openCall[2].timeout).toBe(20000)
        expect(startCall[1][4]).toBe(deck)
        expect(startCall[1][3]).toContain("find(argv[0])")
        expect(startCall[1][3]).not.toContain("presentations[0]")
        expect(startCall[2]).not.toHaveProperty("shell")
    })

    it("uses a short timeout for steps and reads stat for this deck", async () => {
        const exec = fakeExec(() => ok({ state: "viewing", position: 2, slides: 4, steps: 1 }))
        const mac = new MacPowerPoint(exec)
        await mac.open("/d/Deck (FreeShow a).pptx")
        exec.mockClear()

        expect(await mac.stat()).toEqual({ state: "viewing", position: 2, slides: 4, steps: 1 })
        await mac.next()
        await mac.prev()
        await mac.stop()
        expect(exec.mock.calls.map((c: any[]) => c[2].timeout)).toEqual([4000, 4000, 4000, 4000])
        expect(exec.mock.calls[0][1][4]).toBe("/d/Deck (FreeShow a).pptx")
    })

    it("steps, stats and stops only the slide show window of its own presentation", async () => {
        const exec = fakeExec(() => ok("ok"))
        const mac = new MacPowerPoint(exec)
        await mac.open("/d/Deck (FreeShow a).pptx")
        exec.mockClear()

        await mac.next()
        await mac.prev()
        await mac.stop()
        await mac.stat()

        for (const call of exec.mock.calls) {
            const script = call[1][3]
            // the window is found by its presentation, never by position
            expect(script).not.toContain("slideShowWindows[0]")
            expect(script).toContain("showWindow")
            expect(call[1][4]).toBe("/d/Deck (FreeShow a).pptx")
        }
        // with no window of our deck the step command reports "not playing"
        expect(exec.mock.calls[0][1][3]).toContain('throw new Error("Slideshow not playing")')
        expect(exec.mock.calls[0][1][3]).toContain("view(argv[0])")
    })

    it("keeps curly quotes, accents, dashes and emoji in notes through the JSON round trip", async () => {
        const notes = [chars(0x201c) + "quoted" + chars(0x201d) + " " + chars(0x2013) + " se" + chars(0xf1) + "or " + chars(0x2014) + " " + chars(0x1f600), 'straight "quotes" fine']
        const exec = fakeExec(() => ok({ titles: ["a", "b"], notes }))
        const mac = new MacPowerPoint(exec)
        await mac.open("/d/x.pptx")

        const info = await mac.info()
        expect(info.notes).toEqual(notes)
        // read once, then reused
        await mac.info()
        expect(exec.mock.calls.filter((c: any[]) => c[1][3].includes("deck.slides.length")).length).toBe(1)
    })

    it("reports an error reply, a timeout and broken output as separate rejections", async () => {
        const mac = new MacPowerPoint(fakeExec(() => JSON.stringify({ error: "Slideshow not playing" })))
        await expect(mac.next()).rejects.toBe("Slideshow not playing")

        const killed = Object.assign(new Error("timed out"), { killed: true })
        await expect(new MacPowerPoint(fakeExec(() => killed)).stat()).rejects.toBe("presentation app did not answer")

        await expect(new MacPowerPoint(fakeExec(() => "not json")).stat()).rejects.toBe("Invalid response type from connector")
    })

    it("answers each call on its own: a failed call does not change the next reply", async () => {
        let n = 0
        const mac = new MacPowerPoint(fakeExec(() => (n++ === 0 ? new Error("boom") : ok({ state: "editing", position: 1, slides: 4, steps: 1 }))))
        await expect(mac.stat()).rejects.toBe("boom")
        await expect(mac.stat()).resolves.toMatchObject({ state: "editing" })
    })
})
