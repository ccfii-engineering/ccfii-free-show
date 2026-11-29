import fs from "fs"
import os from "os"
import path from "path"
import { getDeckCopyFolder } from "./deckCopy"

// Pictures of the slides of a live deck (1280 px wide PNG, the slide's final state). They are exported lazily and one at a time:
// the current slide first, then the next two, then the rest in the background.

/** 1 based slide numbers in the order they are exported */
export function exportOrder(position: number, slides: number): number[] {
    const first = Math.min(Math.max(Math.floor(position) || 1, 1), Math.max(slides, 1))
    const order: number[] = []
    for (let index = first; index <= Math.min(first + 2, slides); index++) order.push(index)
    for (let index = 1; index <= slides; index++) if (!order.includes(index)) order.push(index)
    return order
}

export class SlideImages {
    private files = new Map<number, string>()
    private failed = new Set<number>()
    private slides = 0
    private position = 1
    private running = false
    private stopped = false
    // the connector gave up exporting (one export ran into its cap): the pictures made so far stay
    private disabled = false

    constructor(
        private folder: string,
        private exportSlide: (index: number, file: string) => Promise<void>,
        private onChange: () => void,
        // background exports wait for this (no step for a while), the first pictures made before the show do not
        private canExport: () => boolean = () => true,
        private retryMs = 500,
        // macOS only: after an export was cancelled (the renderer stayed busy through every retry) the pictures wait for this before the
        // next try; stop() aborts the signal, which ends the wait and removes whatever it registered. Without it (Windows) a cancelled
        // export is tried again as soon as canExport allows, exactly as in v1.16.1 (after the 3 s quiet period).
        private waitForIdle?: (signal: AbortSignal) => Promise<void>
    ) {}

    // aborted by stop(): the waits of this session end with it
    private session = new AbortController()

    setSlides(count: number) {
        if (count === this.slides) return
        this.slides = count
        void this.pump()
    }

    setPosition(position: number) {
        if (!Number.isFinite(position) || position < 1) return
        this.position = position
        void this.pump()
    }

    current(): string | null {
        return this.files.get(this.position) ?? null
    }

    next(): string | null {
        return this.files.get(this.position + 1) ?? null
    }

    /** Export these slides now (before the show starts, nobody is waiting yet). Failures are skipped. */
    async prime(indexes: number[]) {
        for (const index of indexes) {
            if (this.stopped || index < 1 || index > this.slides || this.files.has(index)) continue
            await this.exportOne(index)
        }
    }

    stop() {
        this.stopped = true
        this.session.abort()
        this.files.clear()
    }

    /** true when the export was cancelled and should be tried again once the renderer is idle */
    private async exportOne(index: number): Promise<boolean> {
        const file = path.join(this.folder, `slide-${index}.png`)
        try {
            await this.exportSlide(index, file)
            if (this.stopped) return false
            this.files.set(index, file)
            this.onChange()
        } catch (err) {
            // the renderer stayed busy through every retry: tried again later. Any other failure: this slide stays without a picture
            if (err === "export cancelled") return true
            if (err === "exports disabled") this.disabled = true
            else this.failed.add(index)
        }
        return false
    }

    private async pump() {
        if (this.running || this.stopped || this.disabled) return
        this.running = true
        try {
            while (!this.stopped && !this.disabled) {
                const index = exportOrder(this.position, this.slides).find((slide) => !this.files.has(slide) && !this.failed.has(slide))
                if (!index) break

                // a step is happening: the clicker comes first, the pictures wait
                if (!this.canExport()) {
                    await new Promise((resolve) => setTimeout(resolve, this.retryMs))
                    continue
                }
                // no retry storm: after a cancelled export nothing more is tried until the renderer is idle
                if ((await this.exportOne(index)) && this.waitForIdle) await this.waitForIdle(this.session.signal)
            }
        } finally {
            this.running = false
        }
    }
}

const maxImageBytes = 3 * 1024 * 1024
const imageFile = /^slide-\d+\.png$/

/**
 * The picture as a data URL, or null. Only `slide-<n>.png` inside an `images-<token>` folder of our own folder is read (checked on
 * the real path), so this can never be used to read another file.
 */
export async function readSlideImage(file: string, root: string = os.tmpdir()): Promise<string | null> {
    try {
        const base = await fs.promises.realpath(getDeckCopyFolder(root))
        const real = await fs.promises.realpath(file)
        const folder = path.dirname(real)
        if (path.dirname(folder) !== base || !/^images-[A-Za-z0-9_-]+$/.test(path.basename(folder)) || !imageFile.test(path.basename(real))) return null

        const stat = await fs.promises.stat(real)
        if (!stat.isFile() || stat.size > maxImageBytes) return null
        return `data:image/png;base64,${(await fs.promises.readFile(real)).toString("base64")}`
    } catch {
        return null
    }
}
