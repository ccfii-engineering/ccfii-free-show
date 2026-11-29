import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../..", () => ({ isProd: false }))

import { WinPowerPoint, type WinProcess } from "./winPowerPoint"

class FakeProcess extends EventEmitter {
    written: any[] = []
    killed = false
    pid = 4242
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

function setup(platform = "win32") {
    const processes: FakeProcess[] = []
    const run = vi.fn() as any
    const win = new WinPowerPoint(
        () => {
            const child = new FakeProcess()
            processes.push(child)
            return child as unknown as WinProcess
        },
        run,
        platform
    )
    return { win, processes, run }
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

    it("accepts a one slide deck whose titles and notes arrive as scalars", async () => {
        const { win, processes } = setup()
        const info = win.info()
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: { titles: "Only slide", notes: "Only note" } })
        expect(await info).toMatchObject({ titles: ["Only slide"], notes: ["Only note"] })
    })

    it("maps a display for a rectangle and sets and restores PowerPoint's slideshow screen", async () => {
        const { win, processes } = setup()
        const device = win.displayFor({ x: 3840.2, y: 0, width: 1920, height: 1080 })
        expect(processes[0].written[0]).toMatchObject({ cmd: "displayFor", args: [3840, 0, 1920, 1080] })
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: "\\\\.\\DISPLAY3" })
        expect(await device).toBe("\\\\.\\DISPLAY3")

        const set = win.setDisplay("\\\\.\\DISPLAY3")
        processes[0].reply({ id: processes[0].written[1].id, ok: true, result: { previous: "\\\\.\\DISPLAY1" } })
        expect(await set).toBe("\\\\.\\DISPLAY1")

        const restored = win.restoreDisplay("\\\\.\\DISPLAY1")
        expect(processes[0].written[2]).toMatchObject({ cmd: "restoreDisplay", args: ["\\\\.\\DISPLAY1"] })
        processes[0].reply({ id: processes[0].written[2].id, ok: true, result: "ok" })
        await restored

        // nothing before: the setting is removed again (an empty value)
        const none = win.restoreDisplay(null)
        expect(processes[0].written[3].args).toEqual([""])
        processes[0].reply({ id: processes[0].written[3].id, ok: true, result: "ok" })
        await none
    })

    it("returns null for a rectangle on no display", async () => {
        const { win, processes } = setup()
        const device = win.displayFor({ x: 99999, y: 0, width: 10, height: 10 })
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: null })
        expect(await device).toBeNull()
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

    describe("dispose on app quit", () => {
        it("is a no-op when the connector never started, and idempotent", async () => {
            const { win, processes } = setup()
            await win.dispose()
            await win.dispose(true)
            expect(processes).toHaveLength(0)

            void win.stat().catch(() => {})
            const first = win.dispose(true)
            await first
            await win.dispose()
            expect(processes[0].killed).toBe(true)
        })

        it("ends stdin and lets a script that exits on its own go without a kill", async () => {
            const { win, processes, run } = setup()
            void win.stat().catch(() => {})
            const done = win.dispose()
            await vi.advanceTimersByTimeAsync(0)
            processes[0].emit("exit", 0)
            await done

            expect(processes[0].stdin.end).toHaveBeenCalled()
            expect(processes[0].killed).toBe(false)
            expect(run).not.toHaveBeenCalled()
        })

        it("kills a script that is blocked in COM with taskkill /T /F after about 500 ms", async () => {
            const { win, processes, run } = setup()
            void win.stat().catch(() => {})
            const done = win.dispose()
            await vi.advanceTimersByTimeAsync(499)
            expect(run).not.toHaveBeenCalled()
            await vi.advanceTimersByTimeAsync(2)
            await done

            expect(run).toHaveBeenCalledWith("taskkill", ["/PID", "4242", "/T", "/F"], expect.any(Function))
            expect(processes[0].killed).toBe(true)
        })

        it("uses a plain kill off Windows", async () => {
            const { win, processes, run } = setup("linux")
            void win.stat().catch(() => {})
            const done = win.dispose(true)
            await done
            expect(run).not.toHaveBeenCalled()
            expect(processes[0].killed).toBe(true)
        })

        it("closes only our own copy first, within a short time, and never quits PowerPoint", async () => {
            const { win, processes } = setup()
            const opened = win.open("C:\\temp\\Deck (FreeShow a).pptx")
            processes[0].reply({ id: processes[0].written[0].id, ok: true, result: "x" })
            await opened

            const done = win.dispose()
            await vi.advanceTimersByTimeAsync(0)
            expect(processes[0].written[1]).toMatchObject({ cmd: "close", args: ["C:\\temp\\Deck (FreeShow a).pptx"] })
            // no answer from PowerPoint: after the short time the connector goes anyway
            await vi.advanceTimersByTimeAsync(1600)
            await vi.advanceTimersByTimeAsync(600)
            await done

            expect(processes[0].written.map((request) => request.cmd)).not.toContain("quit")
            expect(processes[0].killed).toBe(true)
        })
    })

    describe("slide pictures", () => {
        it("sends an export only when no other request waits, so stat, next and previous come first", async () => {
            const { win, processes } = setup()
            const stat = win.stat()
            const exported = win.exportSlide(2, "C:\\t\\images-a\\slide-2.png")

            // the export waits behind the stat
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["stat"])
            processes[0].reply({ id: processes[0].written[0].id, ok: true, result: { state: "viewing" } })
            await stat
            await vi.advanceTimersByTimeAsync(200)

            expect(processes[0].written.map((request) => request.cmd)).toEqual(["stat", "export"])
            expect(processes[0].written[1].args).toEqual(["", 2, "C:\\t\\images-a\\slide-2.png"])
            processes[0].reply({ id: processes[0].written[1].id, ok: true, result: { path: "x" } })
            await exported
        })

        it("lets a normal request go out while an export is running, and runs the next export only after a short gap", async () => {
            const { win, processes } = setup()
            const first = win.exportSlide(1, "a.png")
            const second = win.exportSlide(2, "b.png")
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export"])

            // a stat does not wait for the queued exports
            const next = win.stat()
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export", "stat"])

            processes[0].reply({ id: processes[0].written[0].id, ok: true, result: {} })
            processes[0].reply({ id: processes[0].written[1].id, ok: true, result: "ok" })
            await Promise.all([first, next])
            expect(processes[0].written).toHaveLength(2)

            await vi.advanceTimersByTimeAsync(200)
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export", "stat", "export"])
            processes[0].reply({ id: processes[0].written[2].id, ok: true, result: {} })
            await second
        })

        it("a step cancels the exports that are still queued but not the one that is running", async () => {
            const { win, processes } = setup()
            const running = win.exportSlide(1, "a.png")
            const queued = win.exportSlide(2, "b.png")
            const cancelled = expect(queued).rejects.toBe("export cancelled")

            const next = win.next()
            await cancelled
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export", "next"])

            processes[0].reply({ id: processes[0].written[0].id, ok: true, result: {} })
            processes[0].reply({ id: processes[0].written[1].id, ok: true, result: "ok" })
            await Promise.all([running, next])
        })

        it("gives a step that waits behind a running export extra time, so it does not time out falsely", async () => {
            const { win, processes } = setup()
            void win.exportSlide(1, "a.png").catch(() => {})
            const next = win.next()
            let settled = false
            next.then(
                () => (settled = true),
                () => (settled = true)
            )

            // a normal step times out after 4 s, behind an export it gets the export's 6 s on top of its own (the export itself is
            // killed at 6 s, then the step is sent again to the new process)
            await vi.advanceTimersByTimeAsync(9000)
            expect(settled).toBe(false)
            await vi.advanceTimersByTimeAsync(10000)
            expect(settled).toBe(true)
            await expect(next).rejects.toBe("presentation app did not answer")
            void processes
        })

        it("an export that outlives its cap is killed and the connector is restarted, the waiting requests go to the new process", async () => {
            const { win, processes, run } = setup()
            const exported = win.exportSlide(1, "a.png")
            const rejected = expect(exported).rejects.toBe("presentation app did not answer")
            // a stat waits behind the export
            const stat = win.stat()
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export", "stat"])

            await vi.advanceTimersByTimeAsync(6100)
            await rejected

            // only the export was rejected: the process was killed (taskkill /T /F) and a new one got the stat
            expect(processes[0].killed).toBe(true)
            expect(run).toHaveBeenCalledWith("taskkill", ["/PID", "4242", "/T", "/F"], expect.any(Function))
            expect(processes).toHaveLength(2)
            expect(processes[1].written.map((request) => request.cmd)).toEqual(["stat"])
            processes[1].reply({ id: processes[1].written[0].id, ok: true, result: { state: "viewing", position: 1, slides: 3 } })
            expect(await stat).toMatchObject({ state: "viewing" })
        })

        it("a stat that waits behind a running export has its deadline extended, not a false timeout", async () => {
            const { win, processes } = setup()
            void win.exportSlide(1, "a.png").catch(() => {})
            const stat = win.stat()
            let settled = false
            stat.then(
                () => (settled = true),
                () => (settled = true)
            )

            // a stat alone would time out after 4 s
            await vi.advanceTimersByTimeAsync(5500)
            expect(settled).toBe(false)
            expect(win.isExporting()).toBe(true)
            processes[0].reply({ id: processes[0].written[1].id, ok: true, result: { state: "viewing" } })
            await stat
            expect(settled).toBe(true)
        })

        it("caps one export at 6 s", async () => {
            const { win, processes } = setup()
            const exported = win.exportSlide(1, "a.png")
            const rejected = expect(exported).rejects.toBe("presentation app did not answer")
            await vi.advanceTimersByTimeAsync(5900)
            expect(processes[0].written).toHaveLength(1)
            await vi.advanceTimersByTimeAsync(200)
            await rejected
        })

        it("rejects queued exports when the connector ends", async () => {
            const { win } = setup()
            void win.stat().catch(() => {})
            const queued = win.exportSlide(3, "c.png")
            const rejected = expect(queued).rejects.toBeTruthy()
            win.end()
            await rejected
        })
    })
})
