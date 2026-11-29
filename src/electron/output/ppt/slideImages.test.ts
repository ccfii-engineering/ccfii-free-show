import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { cleanupSlideImages, getDeckCopyFolder, getSlideImageFolder } from "./deckCopy"
import { exportOrder, readSlideImage, SlideImages } from "./slideImages"

describe("export order", () => {
    it("exports the current slide first, then the next two, then the rest", () => {
        expect(exportOrder(3, 8)).toEqual([3, 4, 5, 1, 2, 6, 7, 8])
        expect(exportOrder(1, 3)).toEqual([1, 2, 3])
        expect(exportOrder(7, 8)).toEqual([7, 8, 1, 2, 3, 4, 5, 6])
        expect(exportOrder(0, 2)).toEqual([1, 2])
    })
})

describe("SlideImages", () => {
    function setup(slides = 6, fail: number[] = []) {
        const exported: number[] = []
        const onChange = vi.fn()
        const images = new SlideImages(
            "/tmp/freeshow-ppt/images-t1",
            async (index) => {
                exported.push(index)
                await Promise.resolve()
                if (fail.includes(index)) throw new Error("export failed")
            },
            onChange
        )
        images.setSlides(slides)
        return { images, exported, onChange }
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

    it("exports one slide at a time in priority order and publishes every new picture", async () => {
        const { images, exported, onChange } = setup()
        await settle()

        expect(exported).toEqual([1, 2, 3, 4, 5, 6])
        expect(onChange).toHaveBeenCalledTimes(6)
        expect(images.current()).toBe(path.join("/tmp/freeshow-ppt/images-t1", "slide-1.png"))
        expect(images.next()).toBe(path.join("/tmp/freeshow-ppt/images-t1", "slide-2.png"))
    })

    it("moves the current slide to the front when the position changes", async () => {
        const exported: number[] = []
        let release: () => void = () => {}
        const images = new SlideImages(
            "/tmp/x/images-a",
            async (index) => {
                exported.push(index)
                if (exported.length === 1) await new Promise<void>((resolve) => (release = resolve))
            },
            () => {}
        )
        images.setSlides(8)
        await settle()
        images.setPosition(6)
        release()
        await settle()

        // slide 1 was already running, then the new position leads
        expect(exported.slice(0, 4)).toEqual([1, 6, 7, 8])
    })

    it("goes on after a failed export, and does not try that slide again", async () => {
        const { images, exported } = setup(3, [2])
        await settle()
        expect(exported).toEqual([1, 2, 3])
        expect(images.next()).toBeNull()
        images.setPosition(2)
        await settle()
        expect(exported).toEqual([1, 2, 3])
    })

    it("stops: no more exports and no pictures", async () => {
        const { images, exported } = setup(6)
        images.stop()
        await settle()
        expect(images.current()).toBeNull()
        expect(exported.length).toBeLessThanOrEqual(1)
    })
})

describe("SlideImages pacing", () => {
    const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

    it("background exports wait until exports are allowed again", async () => {
        const exported: number[] = []
        let allowed = false
        const images = new SlideImages(
            "/tmp/x/images-a",
            async (index) => void exported.push(index),
            () => {},
            () => allowed,
            5
        )
        images.setSlides(3)
        await settle()
        expect(exported).toEqual([])

        allowed = true
        await settle()
        expect(exported).toEqual([1, 2, 3])
    })

    it("primes the given slides at once, without waiting for the quiet time, and does not export them again", async () => {
        const exported: number[] = []
        const images = new SlideImages(
            "/tmp/x/images-a",
            async (index) => void exported.push(index),
            () => {},
            () => false,
            5
        )
        images.setSlides(5)
        await images.prime([1, 2])
        expect(exported).toEqual([1, 2])
        expect(images.current()).toBe(path.join("/tmp/x/images-a", "slide-1.png"))
        await images.prime([1, 2, 9])
        expect(exported).toEqual([1, 2])
    })

    it("a cancelled export is tried again later, a failed one is not", async () => {
        const attempts: number[] = []
        const images = new SlideImages(
            "/tmp/x/images-a",
            async (index) => {
                attempts.push(index)
                if (index === 1 && attempts.filter((a) => a === 1).length === 1) throw "export cancelled"
                if (index === 2) throw new Error("broken")
            },
            () => {},
            () => true,
            5
        )
        images.setSlides(3)
        await settle()
        expect(attempts.filter((a) => a === 1)).toHaveLength(2)
        expect(attempts.filter((a) => a === 2)).toHaveLength(1)
        expect(images.current()).toBe(path.join("/tmp/x/images-a", "slide-1.png"))
    })
})

describe("SlideImages when the renderer stays busy", () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

    it("after a cancelled export nothing is tried until the renderer is idle, then the pictures continue from the current slide", async () => {
        const attempts: number[] = []
        let cancel = true
        let idle = () => {}
        const waits = vi.fn(() => new Promise<void>((resolve) => (idle = resolve)))
        const images = new SlideImages(
            "/tmp/x/images-a",
            async (index) => {
                attempts.push(index)
                if (cancel) throw "export cancelled"
            },
            () => {},
            () => true,
            1,
            waits
        )
        images.setSlides(3)
        await settle()
        // no loop, no retry storm: one attempt, then the pump waits
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(attempts).toEqual([1])
        expect(waits).toHaveBeenCalledTimes(1)

        cancel = false
        idle()
        await settle()
        expect(attempts).toEqual([1, 1, 2, 3])
        expect(images.current()).toBe(path.join("/tmp/x/images-a", "slide-1.png"))
    })
})

describe("SlideImages waits are cancellable", () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

    it("stop() during the wait for an idle renderer aborts the wait and the pump ends without another try", async () => {
        const attempts: number[] = []
        let signal: AbortSignal | undefined
        const listeners = { added: 0, removed: 0 }
        const waits = vi.fn(
            (given: AbortSignal) =>
                new Promise<void>((resolve) => {
                    signal = given
                    listeners.added++
                    given.addEventListener(
                        "abort",
                        () => {
                            listeners.removed++
                            resolve()
                        },
                        { once: true }
                    )
                })
        )
        const images = new SlideImages(
            "/tmp/x/images-a",
            async (index) => {
                attempts.push(index)
                throw "export cancelled"
            },
            () => {},
            () => true,
            1,
            waits
        )
        images.setSlides(3)
        await settle()
        expect(listeners.added).toBe(1)
        expect(signal?.aborted).toBe(false)

        images.stop()
        await settle()
        expect(signal?.aborted).toBe(true)
        expect(listeners.removed).toBe(1)
        // the session ended: no further export is tried
        expect(attempts).toEqual([1])
    })
})

describe("reading and cleaning up pictures", () => {
    let root = ""
    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "freeshow-images-test-"))
    })
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

    it("reads a slide picture of our own folder as a data URL", async () => {
        const folder = getSlideImageFolder("tok", root)
        fs.mkdirSync(folder, { recursive: true })
        const file = path.join(folder, "slide-2.png")
        fs.writeFileSync(file, Buffer.from([1, 2, 3]))

        expect(await readSlideImage(file, root)).toBe("data:image/png;base64,AQID")
    })

    it("never reads other files: outside our folder, wrong name, a link out, or a huge file", async () => {
        const folder = getSlideImageFolder("tok2", root)
        fs.mkdirSync(folder, { recursive: true })
        const outside = path.join(root, "secret.png")
        fs.writeFileSync(outside, "secret")
        fs.writeFileSync(path.join(folder, "notes.txt"), "x")
        fs.symlinkSync(outside, path.join(folder, "slide-9.png"))
        fs.mkdirSync(path.join(getDeckCopyFolder(root), "other"), { recursive: true })
        fs.writeFileSync(path.join(getDeckCopyFolder(root), "other", "slide-1.png"), "x")
        fs.writeFileSync(path.join(folder, "slide-3.png"), Buffer.alloc(4 * 1024 * 1024))

        expect(await readSlideImage(outside, root)).toBeNull()
        expect(await readSlideImage(path.join(folder, "notes.txt"), root)).toBeNull()
        expect(await readSlideImage(path.join(folder, "slide-9.png"), root)).toBeNull()
        expect(await readSlideImage(path.join(getDeckCopyFolder(root), "other", "slide-1.png"), root)).toBeNull()
        expect(await readSlideImage(path.join(folder, "slide-3.png"), root)).toBeNull()
        expect(await readSlideImage(path.join(folder, "missing.png"), root)).toBeNull()
        expect(fs.existsSync(outside)).toBe(true)
    })

    it("cleans up only our picture folders and keeps the one of the live launch", async () => {
        const cleanupRoot = fs.mkdtempSync(path.join(os.tmpdir(), "freeshow-images-clean-"))
        try {
            const base = getDeckCopyFolder(cleanupRoot)
            for (const token of ["a", "b", "live"]) {
                fs.mkdirSync(getSlideImageFolder(token, cleanupRoot), { recursive: true })
                fs.writeFileSync(path.join(getSlideImageFolder(token, cleanupRoot), "slide-1.png"), "x")
            }
            fs.mkdirSync(path.join(base, "keepme"), { recursive: true })
            fs.writeFileSync(path.join(base, "images-file"), "a file named like a folder")
            const outside = path.join(cleanupRoot, "outside")
            fs.mkdirSync(outside)
            fs.writeFileSync(path.join(outside, "important.txt"), "x")
            fs.symlinkSync(outside, path.join(base, "images-link"))

            await cleanupSlideImages("live", cleanupRoot)

            expect(fs.existsSync(getSlideImageFolder("a", cleanupRoot))).toBe(false)
            expect(fs.existsSync(getSlideImageFolder("b", cleanupRoot))).toBe(false)
            expect(fs.existsSync(getSlideImageFolder("live", cleanupRoot))).toBe(true)
            expect(fs.existsSync(path.join(base, "keepme"))).toBe(true)
            expect(fs.existsSync(path.join(base, "images-file"))).toBe(true)
            expect(fs.existsSync(path.join(outside, "important.txt"))).toBe(true)
        } finally {
            fs.rmSync(cleanupRoot, { recursive: true, force: true })
        }
    })
})
