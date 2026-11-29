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
// the connector counts as dead when nothing at all was answered for this long (or the process exited)
const deadAfter = 15000
// one export is capped at 6 s; a step that waits behind a running export gets that time on top of its own
const exportTimeout = 6000
const exportGap = 150

type Pending = { resolve: (value: any) => void; reject: (reason: any) => void; timer: NodeJS.Timeout }

export class WinPowerPoint {
    private child: WinProcess | null = null
    private pending = new Map<number, Pending>()
    private buffer = ""
    private nextId = 1
    private lastAnswerAt = 0
    // after one export timed out there are no more exports for this connector (the pictures from boot stay)
    private exportsDisabled = false
    // the id of the export the PowerShell process is working on, until it answers (also late) or the process is gone
    private exportInFlight: number | null = null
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
        this.lastAnswerAt = Date.now()
        this.exportInFlight = null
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
            this.exportInFlight = null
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
        // any answer, also a late one, shows the process works
        this.lastAnswerAt = Date.now()
        if (message?.id === this.exportInFlight) this.exportInFlight = null

        // matched by id; a late answer to a request that already timed out is ignored
        const pending = this.pending.get(message?.id)
        if (!pending) {
            this.pumpExports()
            return
        }

        clearTimeout(pending.timer)
        this.pending.delete(message.id)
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

    /** An export is running now (a slow one can delay other requests). */
    isExporting() {
        return this.exportInFlight !== null
    }

    private pumpExports() {
        if (this.exportsDisabled) {
            this.exportQueue.splice(0).forEach((job) => job.reject("exports disabled"))
            return
        }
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
            // behind an export (also one that already timed out and is still working) a request gets that time on top of its own
            const deadline = timeout + (this.exportInFlight !== null && cmd !== "export" ? exportTimeout : 0)
            if (cmd === "export") this.exportInFlight = id
            const timer = setTimeout(() => {
                if (!this.pending.delete(id)) return
                reject("presentation app did not answer")

                // A slow export only ends the pictures: nothing is killed and nothing that waited is sent again (a step that was
                // already written may still run, sending it twice would advance twice).
                if (cmd === "export") {
                    this.exportsDisabled = true
                    this.pumpExports()
                    return
                }
                this.pumpExports()
                // the connector is dead when nothing at all was answered for a long time: the next request starts a new process,
                // the steps that waited are rejected (not sent again), the operator presses again
                if (Date.now() - this.lastAnswerAt >= deadAfter) {
                    this.child = null
                    this.exportInFlight = null
                    this.rejectAll("presentation app connector restarted")
                    this.kill(child)
                }
            }, deadline)
            this.pending.set(id, { resolve, reject, timer })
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
            if (this.exportsDisabled) return reject("exports disabled")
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
