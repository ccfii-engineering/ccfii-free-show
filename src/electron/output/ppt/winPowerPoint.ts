import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process"
import path from "path"
import { isProd } from "../.."

// Our own PowerPoint connector for Windows. The slideshow package's Windows connector builds its JSON without escaping (a quote or
// backslash in a note breaks info()), writes the ANSI/OEM code page, matches replies first-in-first-out (one lost line shifts every
// later answer), opens decks with a 200 ms sleep and then uses ActivePresentation (maybe another deck).
// Here one persistent PowerShell process (winPowerPoint.ps1) talks JSON lines: request {id, cmd, args}, response {id, ok, result|error}.
// Replies are matched by id, text is UTF-8, and every command works on our own presentation.

export type WinProcess = Pick<ChildProcessWithoutNullStreams, "stdin" | "stdout" | "stderr" | "kill" | "on" | "once" | "pid">

export function getScriptPath() {
    // packaged: copied to the resources folder by electron-builder (extraResources), dev: next to this file in src
    return isProd ? path.join(process.resourcesPath, "winPowerPoint.ps1") : path.resolve(__dirname, "../../../../src/electron/output/ppt/winPowerPoint.ps1")
}

function spawnPowerShell(): WinProcess {
    return spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-NonInteractive", "-File", getScriptPath()], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
}

const stepTimeout = 4000
const openTimeout = 20000
const maxTimeouts = 2
// one export is capped at 6 s; a step that waits behind a running export gets that time on top of its own
const exportTimeout = 6000
const exportGap = 150

type Pending = { resolve: (value: any) => void; reject: (reason: any) => void; timer: NodeJS.Timeout; cmd: string; args: (string | number)[]; timeout: number }

export class WinPowerPoint {
    private child: WinProcess | null = null
    private pending = new Map<number, Pending>()
    private buffer = ""
    private nextId = 1
    private timeouts = 0
    private target = ""
    private infoCache: any = null
    // slide pictures are low priority: sent only when no other request is waiting, one at a time, with a short gap between them
    private exportQueue: { index: number; file: string; resolve: () => void; reject: (reason: any) => void }[] = []
    private exportRunning = false
    private lastExportAt = 0

    constructor(
        private spawnProcess: () => WinProcess = spawnPowerShell,
        private run: typeof execFile = execFile,
        private platform: string = process.platform
    ) {}

    private ensure(): WinProcess {
        if (this.child) return this.child

        const child = this.spawnProcess()
        this.child = child
        this.buffer = ""
        child.stdout.setEncoding("utf8")
        child.stdout.on("data", (chunk: string) => this.receive(child, chunk))
        // what the script says on stderr (a script that dies before its first answer) goes into the error
        let stderr = ""
        child.stderr?.on("data", (chunk: any) => {
            stderr = (stderr + String(chunk)).slice(-1000)
        })
        const lost = (reason: string) => {
            if (this.child !== child) return
            this.child = null
            this.rejectAll(reason)
        }
        child.on("exit", (code: number | null) => lost(`presentation app connector stopped (exit code ${code ?? "none"})${stderr.trim() ? ": " + stderr.trim() : ""}`))
        child.on("error", (error: Error) => lost(`presentation app connector could not start: ${error?.message || error}`))
        return child
    }

    private receive(child: WinProcess, chunk: string) {
        if (this.child !== child) return
        this.buffer += chunk
        let index: number
        while ((index = this.buffer.indexOf("\n")) >= 0) {
            const line = this.buffer.slice(0, index).trim()
            this.buffer = this.buffer.slice(index + 1)
            if (line) this.answer(line)
        }
    }

    private answer(line: string) {
        let message: any
        try {
            message = JSON.parse(line)
        } catch {
            // a broken line has no id to reject: its request times out on its own
            return
        }
        // matched by id; a late answer to a request that already timed out is ignored
        const pending = this.pending.get(message?.id)
        if (!pending) return

        clearTimeout(pending.timer)
        this.pending.delete(message.id)
        this.timeouts = 0
        this.pumpExports()
        if (message.ok) pending.resolve(message.result)
        else pending.reject(String(message.error ?? "Something went wrong with the presentation controller"))
    }

    private kill(child: WinProcess) {
        try {
            if (this.platform === "win32" && child.pid) this.run("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => {})
            child.kill()
        } catch {
            // already gone
        }
    }

    /** Replace a stuck process: the requests that waited behind it are sent again to the new one. */
    private restart(child: WinProcess) {
        if (this.child === child) this.child = null
        this.kill(child)

        const waiting = [...this.pending.values()]
        this.pending.clear()
        waiting.forEach((entry) => {
            clearTimeout(entry.timer)
            this.call(entry.cmd, entry.args, entry.timeout).then(entry.resolve, entry.reject)
        })
        this.pumpExports()
    }

    /** An export is running now (a slow one can delay other requests). */
    isExporting() {
        return this.exportRunning
    }

    private pumpExports() {
        if (this.exportRunning || this.pending.size > 0 || !this.exportQueue.length) return

        const wait = this.lastExportAt + exportGap - Date.now()
        if (wait > 0) {
            setTimeout(() => this.pumpExports(), wait)
            return
        }

        const job = this.exportQueue.shift()!
        this.exportRunning = true
        this.call("export", [this.target, job.index, job.file], exportTimeout)
            .then(() => job.resolve(), job.reject)
            .finally(() => {
                this.exportRunning = false
                this.lastExportAt = Date.now()
                this.pumpExports()
            })
    }

    private rejectAll(reason: string) {
        this.exportQueue.splice(0).forEach((job) => job.reject(reason))
        this.pending.forEach((pending) => {
            clearTimeout(pending.timer)
            pending.reject(reason)
        })
        this.pending.clear()
    }

    private call(cmd: string, args: (string | number)[] = [], timeout = stepTimeout): Promise<any> {
        return new Promise((resolve, reject) => {
            let child: WinProcess
            try {
                child = this.ensure()
            } catch (err) {
                return reject(String(err))
            }

            const id = this.nextId++
            const deadline = timeout + (this.exportRunning && cmd !== "export" ? exportTimeout : 0)
            const timer = setTimeout(() => {
                if (!this.pending.delete(id)) return
                reject("presentation app did not answer")

                // COM is serial: an export that outlives its cap keeps blocking everything behind it. Kill that process and start a
                // new one (it attaches to our presentation by path), reject only this export and send the waiting requests again.
                if (cmd === "export") {
                    this.restart(child)
                    return
                }
                this.pumpExports()
                // two timeouts in a row: the process is stuck, start a new one for the next request
                if (++this.timeouts >= maxTimeouts) {
                    this.timeouts = 0
                    this.child = null
                    this.rejectAll("presentation app connector restarted")
                    this.kill(child)
                }
            }, deadline)
            this.pending.set(id, { resolve, reject, timer, cmd, args, timeout })
            child.stdin.write(JSON.stringify({ id, cmd, args }) + "\n", "utf8")
        })
    }

    boot() {
        return this.call("boot", [], openTimeout)
    }
    async open(deckPath: string) {
        this.target = deckPath
        this.infoCache = null
        await this.call("open", [deckPath], openTimeout)
    }
    start() {
        return this.call("start", [this.target], openTimeout)
    }
    // a step cancels the exports that are still queued, but not the one that is running
    private cancelQueuedExports() {
        this.exportQueue.splice(0).forEach((job) => job.reject("export cancelled"))
    }

    next() {
        this.cancelQueuedExports()
        return this.call("next", [this.target])
    }
    prev() {
        this.cancelQueuedExports()
        return this.call("previous", [this.target])
    }
    stop() {
        this.cancelQueuedExports()
        return this.call("stop", [this.target])
    }
    stat() {
        return this.call("stat", [this.target])
    }
    // titles and notes do not change during a show: read once, then reuse
    async info() {
        if (this.infoCache) return this.infoCache
        const answer = await this.call("info", [this.target], openTimeout)
        // PowerShell 5.1 can turn a one element array into a scalar: accept both
        const list = (value: unknown) => (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
        const info = { ...answer, titles: list(answer?.titles), notes: list(answer?.notes) }
        this.infoCache = info
        return info
    }

    /** Export slide `index` (1 based) of our presentation as a PNG file. Runs when nothing else is waiting for the connector. */
    exportSlide(index: number, file: string): Promise<void> {
        return new Promise((resolve, reject) => {
            this.exportQueue.push({ index, file, resolve, reject })
            this.pumpExports()
        })
    }

    /** The device name of the display that holds the middle of this rectangle (physical pixels), like \\.\DISPLAY3, or null. */
    async displayFor(rect: { x: number; y: number; width: number; height: number }): Promise<string | null> {
        const device = await this.call("displayFor", [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)])
        return typeof device === "string" && device ? device : null
    }

    /** Make PowerPoint's slide show use this display. Returns what it had before, to put back with restoreDisplay. */
    async setDisplay(device: string): Promise<string | null> {
        const answer = await this.call("setDisplay", [device])
        return typeof answer?.previous === "string" && answer.previous ? answer.previous : null
    }

    restoreDisplay(previous: string | null) {
        return this.call("restoreDisplay", [previous || ""])
    }
    // closes our own copy only (the script never touches another presentation)
    async close(deckPath: string = this.target) {
        if (!deckPath) return
        await this.call("close", [deckPath])
    }
    first() {
        return Promise.reject("not supported")
    }
    last() {
        return Promise.reject("not supported")
    }
    /**
     * App quit: close our own managed copy (within a short time), end stdin so the script leaves its loop, wait about 500 ms, then
     * kill what is left (taskkill /T /F on Windows when it is blocked in COM). PowerPoint itself and the user's own presentations are
     * never closed. Safe to call twice or when the connector never started. `immediate` skips the waits (will-quit).
     */
    async dispose(immediate = false) {
        const child = this.child
        if (!child) return

        if (!immediate && this.target) {
            await Promise.race([this.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))])
        }

        // a second call (or the exit listener) finds no child
        if (this.child !== child) return
        this.child = null
        this.rejectAll("presentation app connector ended")
        const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)))
        try {
            child.stdin.end()
        } catch {
            // already closed
        }

        const done = immediate ? false : await Promise.race([exited, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500))])
        if (done) return

        try {
            if (this.platform === "win32" && child.pid) this.run("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => {})
            child.kill()
        } catch {
            // already gone
        }
    }

    end() {
        this.rejectAll("presentation app connector ended")
        const child = this.child
        this.child = null
        try {
            child?.stdin.end()
            child?.kill()
        } catch {
            // already gone
        }
    }
}
