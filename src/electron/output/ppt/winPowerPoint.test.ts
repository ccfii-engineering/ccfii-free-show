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

    it("a timed out request does not kill the process, only 15 s without any answer does, and the next request starts a new one", async () => {
        const { win, processes } = setup()
        for (let attempt = 0; attempt < 3; attempt++) {
            const request = win.stat()
            const rejected = expect(request).rejects.toBe("presentation app did not answer")
            await vi.advanceTimersByTimeAsync(4000)
            await rejected
        }
        // 12 s without an answer: still the same process
        expect(processes[0].killed).toBe(false)

        const last = win.stat()
        const lastRejected = expect(last).rejects.toBe("presentation app did not answer")
        await vi.advanceTimersByTimeAsync(4000)
        await lastRejected
        expect(processes[0].killed).toBe(true)

        const next = win.stat()
        expect(processes).toHaveLength(2)
        processes[1].reply({ id: processes[1].written[0].id, ok: true, result: { state: "editing" } })
        expect(await next).toEqual({ state: "editing" })
    })

    it("an answer resets the dead timer, and a connector restart rejects the waiting steps instead of sending them again", async () => {
        const { win, processes } = setup()
        const first = win.stat()
        const firstRejected = expect(first).rejects.toBe("presentation app did not answer")
        await vi.advanceTimersByTimeAsync(4000)
        await firstRejected

        // an answer (also a late one) shows the process works
        processes[0].reply({ id: processes[0].written[0].id, ok: true, result: {} })
        const step = win.next()
        const stepRejected = expect(step).rejects.toBe("presentation app did not answer")
        await vi.advanceTimersByTimeAsync(4000)
        await stepRejected
        expect(processes[0].killed).toBe(false)

        // now nothing is answered for 15 s: the process is replaced, the step that waits is rejected and never written again
        for (let attempt = 0; attempt < 2; attempt++) {
            const request = win.stat()
            const rejected = expect(request).rejects.toBe("presentation app did not answer")
            await vi.advanceTimersByTimeAsync(4000)
            await rejected
        }
        const waiting = win.next()
        const waitingRejected = expect(waiting).rejects.toBeTruthy()
        await vi.advanceTimersByTimeAsync(4000)
        await waitingRejected
        expect(processes[0].killed).toBe(true)
        void win.stat().catch(() => {})
        expect(processes[1].written.map((request) => request.cmd)).toEqual(["stat"])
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

    it("a replacement process that cannot attach answers with an error, which stays an error for the caller (not closed)", async () => {
        const { win, processes } = setup()
        const stat = win.stat()
        processes[0].reply({ id: processes[0].written[0].id, ok: false, error: "not attached" })
        await expect(stat).rejects.toBe("not attached")

        // PowerPoint really gone: the script answers closed, that is a normal answer
        const closed = win.stat()
        processes[0].reply({ id: processes[0].written[1].id, ok: true, result: { state: "closed", position: 0, slides: 0 } })
        expect(await closed).toMatchObject({ state: "closed" })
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

        it("a step that waits behind a stalled export gets extra time and is executed exactly once", async () => {
            const { win, processes } = setup()
            const exported = win.exportSlide(1, "a.png")
            const exportRejected = expect(exported).rejects.toBe("presentation app did not answer")
            const next = win.next()
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export", "next"])

            // the export hits its 6 s cap: it is rejected, nothing is killed and the step is not written again
            await vi.advanceTimersByTimeAsync(6100)
            await exportRejected
            expect(processes[0].killed).toBe(false)
            expect(processes).toHaveLength(1)
            expect(processes[0].written.map((request) => request.cmd)).toEqual(["export", "next"])

            // the stalled process finally works through both: the step answers once
            processes[0].reply({ id: processes[0].written[0].id, ok: true, result: {} })
            processes[0].reply({ id: processes[0].written[1].id, ok: true, result: "ok" })
            await next
            expect(processes[0].written.filter((request) => request.cmd === "next")).toHaveLength(1)
        })

        it("after an export timed out there are no more exports, queued ones are rejected, and the deadlines stay extended until it answers", async () => {
            const { win, processes } = setup()
            const first = win.exportSlide(1, "a.png")
            const firstRejected = expect(first).rejects.toBe("presentation app did not answer")
            const queued = win.exportSlide(2, "b.png")
            const queuedRejected = expect(queued).rejects.toBe("exports disabled")
            await vi.advanceTimersByTimeAsync(6100)
            await firstRejected
            await queuedRejected
            await expect(win.exportSlide(3, "c.png")).rejects.toBe("exports disabled")
            expect(win.isExporting()).toBe(true)

            // the export is still working in PowerShell: a stat waits behind it with the extended deadline
            const stat = win.stat()
            let settled = false
            stat.then(
                () => (settled = true),
                () => (settled = true)
            )
            await vi.advanceTimersByTimeAsync(8000)
            expect(settled).toBe(false)

            // its late answer ends the extension
            processes[0].reply({ id: processes[0].written[0].id, ok: true, result: {} })
            expect(win.isExporting()).toBe(false)
            processes[0].reply({ id: processes[0].written[1].id, ok: true, result: { state: "viewing" } })
            await stat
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
