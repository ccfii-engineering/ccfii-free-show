import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../..", () => ({ isProd: false }))

import { WinPowerPoint, type WinProcess } from "./winPowerPoint"

class FakeProcess extends EventEmitter {
    written: any[] = []
    killed = false
    stdout: any = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
    stderr: any = new EventEmitter()
    stdin: any = {
        write: (text: string) => {
            text.split("\n")
                .filter(Boolean)
                .forEach((line) => this.written.push(JSON.parse(line)))
            return true
        },
        end: vi.fn()
    }
    kill() {
        this.killed = true
        return true
    }
    reply(message: any) {
        this.stdout.emit("data", JSON.stringify(message) + "\n")
    }
}

function setup() {
    const processes: FakeProcess[] = []
    const win = new WinPowerPoint(() => {
        const child = new FakeProcess()
        processes.push(child)
        return child as unknown as WinProcess
    })
    return { win, processes }
}

describe("WinPowerPoint", () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it("sends one JSON line per request with an id, the command and the deck path", async () => {
        const { win, processes } = setup()
        const opened = win.open("C:\\temp\\Deck (FreeShow a).pptx")
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: "C:\\temp\\Deck (FreeShow a).pptx" })
        await opened

        const stat = win.stat()
        expect(processes[0].written[1]).toMatchObject({ cmd: "stat", args: ["C:\\temp\\Deck (FreeShow a).pptx"] })
        processes[0].reply({ id: processes[0].written[1].id, ok: true, result: { state: "viewing", position: 2, slides: 4 } })
        expect(await stat).toEqual({ state: "viewing", position: 2, slides: 4 })
        expect(processes[0].stdout.setEncoding).toHaveBeenCalledWith("utf8")
    })

    it("matches answers by id, also when they arrive out of order or split across chunks", async () => {
        const { win, processes } = setup()
        const first = win.stat()
        const second = win.next()
        const [a, b] = processes[0].written

        const line = JSON.stringify({ id: b.id, ok: true, result: "second" }) + "\n" + JSON.stringify({ id: a.id, ok: true, result: "first" }) + "\n"
        processes[0].stdout.emit("data", line.slice(0, 20))
        processes[0].stdout.emit("data", line.slice(20))

        expect(await first).toBe("first")
        expect(await second).toBe("second")
    })

    it("rejects an error answer and ignores an unknown or late id", async () => {
        const { win, processes } = setup()
        const step = win.next()
        processes[0].reply({ id: 999, ok: true, result: "stray" })
        processes[0].reply({ id: processes[0].written[0].id, ok: false, error: "Slideshow not playing" })
        await expect(step).rejects.toBe("Slideshow not playing")
    })

    it("times out one request and respawns the process after two timeouts in a row", async () => {
        const { win, processes } = setup()
        const first = win.stat()
        const firstResult = expect(first).rejects.toBe("presentation app did not answer")
        await vi.advanceTimersByTimeAsync(4000)
        await firstResult
        expect(processes[0].killed).toBe(false)

        const second = win.stat()
        const secondResult = expect(second).rejects.toBe("presentation app did not answer")
        await vi.advanceTimersByTimeAsync(4000)
        await secondResult
        expect(processes[0].killed).toBe(true)

        // the next request starts a new process
        const third = win.stat()
        expect(processes).toHaveLength(2)
        processes[1].reply({ id: processes[1].written[0].id, ok: true, result: { state: "editing" } })
        expect(await third).toEqual({ state: "editing" })
    })

    it("a late answer to a timed out request does not answer the next request", async () => {
        const { win, processes } = setup()
        const first = win.stat()
        const firstResult = expect(first).rejects.toBe("presentation app did not answer")
        await vi.advanceTimersByTimeAsync(4000)
        await firstResult

        const second = win.next()
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: "late" })
        processes[0].reply({ id: processes[0].written[1].id, ok: true, result: "right" })
        expect(await second).toBe("right")
    })

    it("gives open a longer timeout than a step", async () => {
        const { win, processes } = setup()
        const opened = win.open("C:\\d.pptx")
        let settled = false
        opened.then(
            () => (settled = true),
            () => (settled = true)
        )

        // past the 4 s step timeout the open is still waiting
        await vi.advanceTimersByTimeAsync(10000)
        expect(settled).toBe(false)

        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: "x" })
        await opened
        expect(settled).toBe(true)
    })

    it("rejects pending requests when the process exits and starts a new one next time", async () => {
        const { win, processes } = setup()
        const step = win.stat()
        processes[0].stderr.emit("data", "Cannot set the console encoding")
        processes[0].emit("exit", 1)
        await expect(step).rejects.toBe("presentation app connector stopped (exit code 1): Cannot set the console encoding")

        void win.stat()
        expect(processes).toHaveLength(2)
    })

    it("rejects every pending request when the script dies at start and when it cannot be spawned", async () => {
        const { win, processes } = setup()
        const first = win.boot()
        const second = win.stat()
        processes[0].emit("exit", 1)
        await expect(first).rejects.toContain("exit code 1")
        await expect(second).rejects.toContain("connector stopped")

        const third = win.boot()
        processes[1].emit("error", new Error("spawn powershell.exe ENOENT"))
        await expect(third).rejects.toContain("could not start: spawn powershell.exe ENOENT")
    })

    it("round trips notes with quotes, backslashes, curly quotes, accents and emoji as UTF-8", async () => {
        const { win, processes } = setup()
        const notes = ['He said "go" and \\path\\', String.fromCodePoint(0x201c) + "curly" + String.fromCodePoint(0x201d), "se" + String.fromCodePoint(0xf1) + "or", String.fromCodePoint(0x1f600)]
        const info = win.info()
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: { titles: ["a", "b", "c", "d"], notes } })

        expect((await info).notes).toEqual(notes)
        // read once, then reused
        expect(await win.info()).toBeTruthy()
        expect(processes[0].written).toHaveLength(1)
    })

    it("closes only the copy it is given", async () => {
        const { win, processes } = setup()
        const closed = win.close("C:\\temp\\Old (FreeShow a).pptx")
        expect(processes[0].written[0]).toMatchObject({ cmd: "close", args: ["C:\\temp\\Old (FreeShow a).pptx"] })
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: "ok" })
        await closed
    })
})
