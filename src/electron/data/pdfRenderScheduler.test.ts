import { afterEach, describe, expect, it, vi } from "vitest"
import { pendingIdleWaiters, RENDERER_RETRY_DELAY_MS, runPreviewWithRendererLock, runWithRendererLock, waitForRendererIdle } from "./pdfRenderScheduler"

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const gate = () => {
    let open!: () => void
    const promise = new Promise<void>((resolve) => (open = resolve))
    return { promise, open }
}

describe("PDF render scheduler", () => {
    it("runs an import that arrives during previews before the remaining preview pages, and never fails it", async () => {
        const events: string[] = []
        const firstPage = gate()
        const page = (name: string, wait?: Promise<void>) => () =>
            runPreviewWithRendererLock(async () => {
                events.push("start:" + name)
                await wait
                events.push("end:" + name)
            })

        const previews = [page("p1", firstPage.promise)(), page("p2")(), page("p3")()]
        await tick()
        const imported = runWithRendererLock(undefined, async () => {
            events.push("start:import")
            await tick()
            events.push("end:import")
            return "done"
        })
        await tick()
        firstPage.open()

        expect(await imported).toBe("done")
        await Promise.all(previews)
        expect(events).toEqual(["start:p1", "end:p1", "start:import", "end:import", "start:p2", "end:p2", "start:p3", "end:p3"])
    })

    it("makes previews wait for a running import and then finish", async () => {
        const events: string[] = []
        const importing = gate()
        const imported = runWithRendererLock(undefined, async () => {
            events.push("import")
            await importing.promise
        })
        const preview = runPreviewWithRendererLock(async () => {
            events.push("preview")
            return 7
        })
        await tick()
        expect(events).toEqual(["import"])
        importing.open()
        await imported
        expect(await preview).toBe(7)
        expect(events).toEqual(["import", "preview"])
    })

    it("tries a preview again with a growing pause when the renderer's slot is taken, without holding the slot", async () => {
        const pauses: number[] = []
        const events: string[] = []
        let calls = 0
        const preview = runPreviewWithRendererLock(
            async () => {
                calls++
                if (calls <= 3) throw new Error("Another PDF render job is already active")
                return "ok"
            },
            [500, 1000, 2000],
            async (ms) => {
                pauses.push(ms)
                // an import that arrives during a pause is not blocked by the waiting preview
                if (!events.length) await runWithRendererLock(undefined, async () => void events.push("import"))
            }
        )
        expect(await preview).toBe("ok")
        expect(pauses).toEqual([500, 1000, 2000])
        expect(events).toEqual(["import"])
    })

    it("gives up after the last pause and does not retry other errors", async () => {
        const pauses: number[] = []
        const sleep = async (ms: number) => void pauses.push(ms)
        let busyCalls = 0
        await expect(
            runPreviewWithRendererLock(
                async () => {
                    busyCalls++
                    throw new Error("Another PDF render job is already active")
                },
                [500, 1000],
                sleep
            )
        ).rejects.toThrow("already active")
        expect(busyCalls).toBe(3)
        expect(pauses).toEqual([500, 1000])

        let otherCalls = 0
        await expect(
            runPreviewWithRendererLock(
                async () => {
                    otherCalls++
                    throw new Error("Permission denied")
                },
                [500],
                sleep
            )
        ).rejects.toThrow("Permission denied")
        expect(otherCalls).toBe(1)
    })

    it("tells when the slot is idle: after the import and the waiting previews, then the minimum pause", async () => {
        const importing = gate()
        const events: string[] = []
        const imported = runWithRendererLock(undefined, async () => void (await importing.promise))
        const preview = runPreviewWithRendererLock(async () => void events.push("preview"))
        const idle = waitForRendererIdle(undefined, 20).then(() => events.push("idle"))
        await tick()
        expect(events).toEqual([])

        importing.open()
        await Promise.all([imported, preview, idle])
        expect(events).toEqual(["preview", "idle"])
    })

    describe("busy outside the lock", () => {
        afterEach(() => vi.useRealTimers())

        it("an idle scheduler gives no immediate retry: the wait lasts the minimum pause", async () => {
            vi.useFakeTimers()
            let done = false
            void waitForRendererIdle().then(() => (done = true))
            await vi.advanceTimersByTimeAsync(RENDERER_RETRY_DELAY_MS - 1)
            expect(done).toBe(false)
            await vi.advanceTimersByTimeAsync(1)
            expect(done).toBe(true)
        })

        it("a busy scheduler adds its own time: the pause starts when it turns idle", async () => {
            vi.useFakeTimers()
            const importing = gate()
            const imported = runWithRendererLock(undefined, async () => void (await importing.promise))
            let done = false
            void waitForRendererIdle().then(() => (done = true))
            await vi.advanceTimersByTimeAsync(RENDERER_RETRY_DELAY_MS * 2)
            expect(done).toBe(false)

            importing.open()
            await imported
            await vi.advanceTimersByTimeAsync(RENDERER_RETRY_DELAY_MS - 1)
            expect(done).toBe(false)
            await vi.advanceTimersByTimeAsync(1)
            expect(done).toBe(true)
        })

        it("an aborted wait ends at once and leaves no listener behind (idle waiter, timer or abort listener)", async () => {
            vi.useFakeTimers()
            const importing = gate()
            const imported = runWithRendererLock(undefined, async () => void (await importing.promise))
            const controller = new AbortController()
            const waiting = waitForRendererIdle(controller.signal)
            expect(pendingIdleWaiters()).toBe(1)

            controller.abort()
            await waiting
            expect(pendingIdleWaiters()).toBe(0)

            // an abort during the pause after idle clears the timer too
            importing.open()
            await imported
            const second = new AbortController()
            const pausing = waitForRendererIdle(second.signal)
            expect(vi.getTimerCount()).toBe(1)
            second.abort()
            await pausing
            expect(vi.getTimerCount()).toBe(0)
            expect(pendingIdleWaiters()).toBe(0)

            // an already aborted signal never registers anything
            await waitForRendererIdle(second.signal)
            expect(pendingIdleWaiters()).toBe(0)
        })
    })
})
