// One scheduler for the single PDF render slot (the PDF_RENDER_* job of the renderer process). Imports (the user's own work) and the
// slide pictures of a live deck both go through it, so they never hold the slot at the same time.
// An import always runs before the waiting previews; a preview is one page (open, render, close), so an import waits for at most one page.

type Waiter = { priority: boolean; go: () => void }

const waiting: Waiter[] = []
const idleWaiters: (() => void)[] = []
let busy = false

function startNext() {
    if (busy || !waiting.length) return
    const index = waiting.findIndex((waiter) => waiter.priority)
    const [waiter] = waiting.splice(index === -1 ? 0 : index, 1)
    busy = true
    waiter.go()
}

function acquire(priority: boolean): Promise<() => void> {
    return new Promise((resolve) => {
        const release = () => {
            busy = false
            startNext()
            if (!busy && !waiting.length) idleWaiters.splice(0).forEach((resolve) => resolve())
        }
        waiting.push({ priority, go: () => resolve(release) })
        startNext()
    })
}

/** The least pause after a preview gave up because the renderer's slot is taken outside the scheduler. */
export const RENDERER_RETRY_DELAY_MS = 5000

/**
 * Resolves once the scheduler is idle (no job holds the slot, none waits) and then `minDelayMs` more: the busy error comes from PDF.js
 * being occupied outside the scheduler's lock, so an idle scheduler says nothing about the renderer and a retry must never follow at
 * once. Nothing is polled. `signal` ends the wait (resolving it) and removes its idle listener and timer.
 */
export function waitForRendererIdle(signal?: AbortSignal, minDelayMs: number = RENDERER_RETRY_DELAY_MS): Promise<void> {
    return new Promise((resolve) => {
        if (signal?.aborted) return resolve()
        let timer: NodeJS.Timeout | undefined
        let done = false
        const finish = () => {
            if (done) return
            done = true
            clearTimeout(timer)
            const index = idleWaiters.indexOf(onIdle)
            if (index !== -1) idleWaiters.splice(index, 1)
            signal?.removeEventListener("abort", finish)
            resolve()
        }
        const onIdle = () => {
            if (!done) timer = setTimeout(finish, minDelayMs)
        }
        signal?.addEventListener("abort", finish, { once: true })
        if (!busy && !waiting.length) onIdle()
        else idleWaiters.push(onIdle)
    })
}

/** waits for the renderer that are still registered (tests) */
export const pendingIdleWaiters = () => idleWaiters.length

function abortError() {
    const error = new Error("Import cancelled")
    error.name = "AbortError"
    return error
}

/** An import: waits for the slot ahead of every waiting preview. A canceled caller never starts. */
export async function runWithRendererLock<T>(signal: AbortSignal | undefined, action: () => Promise<T>): Promise<T> {
    const release = await acquire(true)
    try {
        if (signal?.aborted) throw abortError()
        return await action()
    } finally {
        release()
    }
}

export const PREVIEW_BACKOFF_MS = [500, 1000, 2000, 2000, 2000]

const busyError = (error: unknown) => String((error as any)?.message ?? error).includes("already active")

/**
 * A slide preview: queued behind every import. The queue itself does the waiting (nothing is polled); only when the renderer reports
 * that its slot is taken by something outside this scheduler is the job tried again, with a growing pause and without the slot held,
 * so an import that arrives meanwhile goes first. After the last pause the error is thrown.
 */
export async function runPreviewWithRendererLock<T>(action: () => Promise<T>, backoffMs: number[] = PREVIEW_BACKOFF_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        const release = await acquire(false)
        try {
            return await action()
        } catch (error) {
            if (!busyError(error) || attempt >= backoffMs.length) throw error
        } finally {
            release()
        }
        await sleep(backoffMs[attempt])
    }
}
