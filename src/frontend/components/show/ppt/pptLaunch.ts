import { isPptLive } from "../../../../common/presentation/pptRemoteState"

// Lifecycle of a Controller-mode deck: idle -> booting -> live (waiting for the output's first frame) -> on air -> idle.
// Launching never changes the output. The ppt slide is put on the output only when the deck is live, and the background
// is cleared only when the OUTPUT window has a frame. Effects are injected so every transition can be tested.

export type LaunchPhase = "idle" | "booting" | "live" | "onAir"

export interface LaunchEffects {
    newToken(): string
    start(request: { path: string; program: string; token: string }): void
    stop(): void
    /** put the ppt slide (carrying the launch token) on the outputs */
    showSlide(path: string, name: string, token: string): void
    /** active outputs that now show the ppt slide */
    targetOutputs(): string[]
    clearBackground(outputId: string): void
    /** take a slide that never got a frame back down */
    clearSlide(): void
    /** forget the presentation data (no live deck) */
    resetState(): void
    /** show or hide the window chooser, even if a window was selected on its own */
    chooseWindow(on: boolean): void
    alert(message: string): void
    /** readable name of an output for alerts */
    outputName?(outputId: string): string
    setTimer(run: () => void, ms: number): unknown
    clearTimer(handle: unknown): void
    onPhase?(phase: LaunchPhase): void
}

export interface LaunchOptions {
    bootMs?: number
    frameMs?: number
}

export interface PptFrame {
    path: string
    outputId: string
    token: string
}

export interface PptLaunch {
    phase(): LaunchPhase
    path(): string
    /** token of the current launch, empty when idle */
    token(): string
    launch(path: string, program: string, name: string): void
    /** returns whether the app may store this state as the current presentation data */
    onState(data: any): boolean
    /** an output window drew its first frame of the deck's window capture */
    onFrame(frame: PptFrame): void
    /** the operator picked a window again: wait for the frame of every output that has none yet */
    retryFrames(): void
    /** clear, clear all, another show or stop: ends a launch */
    cancel(): void
    cancelUnless(path: string): void
}

export function createPptLaunch(fx: LaunchEffects, options: LaunchOptions = {}): PptLaunch {
    const bootMs = options.bootMs ?? 30000
    const frameMs = options.frameMs ?? 5000

    let phase: LaunchPhase = "idle"
    let token = ""
    let path = ""
    let name = ""
    let timer: unknown = null
    let targets = new Set<string>()
    let ready = new Set<string>()
    // one frame timeout per targeted output, so a second capture that fails is not hidden by the first one working
    let frameTimers = new Map<string, unknown>()
    let failed = new Set<string>()

    function setPhase(next: LaunchPhase) {
        phase = next
        fx.onPhase?.(next)
    }
    function stopTimer() {
        if (timer !== null) fx.clearTimer(timer)
        timer = null
    }
    function clearFrameTimers() {
        frameTimers.forEach((handle) => fx.clearTimer(handle))
        frameTimers = new Map()
        failed = new Set()
    }
    function waitForFrame(outputId: string) {
        const old = frameTimers.get(outputId)
        if (old !== undefined) fx.clearTimer(old)
        frameTimers.set(
            outputId,
            fx.setTimer(() => {
                frameTimers.delete(outputId)
                if ((phase !== "live" && phase !== "onAir") || ready.has(outputId)) return
                failed.add(outputId)
                fx.alert(`The presentation window could not be captured on output "${fx.outputName?.(outputId) || outputId}". Choose the window in the preview. That output keeps its previous content.`)
                fx.chooseWindow(true)
            }, frameMs)
        )
    }
    function startTimer(run: () => void, ms: number) {
        stopTimer()
        timer = fx.setTimer(run, ms)
    }

    function launch(nextPath: string, program: string, nextName: string) {
        // a restart follows the same rules: the old output stays on air until the new deck has a frame
        stopTimer()
        clearFrameTimers()
        fx.chooseWindow(false)
        token = fx.newToken()
        path = nextPath
        name = nextName
        targets = new Set()
        ready = new Set()
        setPhase("booting")
        fx.start({ path, program, token })

        startTimer(() => {
            if (phase !== "booting") return
            timer = null
            fx.alert("The presentation app did not start in time. Try again, or open the file in PowerPoint or Keynote first.")
            fx.stop()
            fx.resetState()
            token = ""
            setPhase("idle")
        }, bootMs)
    }

    function onState(data: any) {
        // every state must belong to the current launch
        if (!data || !token || data.token !== token) return false

        const live = isPptLive(data) && data.id === path
        if (isPptLive(data) && !live) return false

        if (phase === "idle") {
            // the app answers again after a gap: only the data returns, the lifecycle stays idle
            return true
        }

        if (!live) {
            // the deck ended or stopped answering
            if (phase === "live") {
                // never got a frame: take the slide back down and stop
                stopTimer()
                clearFrameTimers()
                fx.chooseWindow(false)
                setPhase("idle")
                fx.clearSlide()
                fx.stop()
            } else if (phase === "onAir") {
                // the slide stays like after a manual stop until the operator clears it
                setPhase("idle")
            }
            return true
        }

        if (phase === "booting") {
            stopTimer()
            setPhase("live")
            fx.showSlide(path, name, token)
            targets = new Set(fx.targetOutputs())
            ready = new Set()
            clearFrameTimers()
            targets.forEach(waitForFrame)
        }
        return true
    }

    function onFrame(frame: PptFrame) {
        if (phase !== "live" && phase !== "onAir") return
        // only a real output window of this launch, for this deck
        if (frame.token !== token || frame.path !== path || !targets.has(frame.outputId) || ready.has(frame.outputId)) return

        ready.add(frame.outputId)
        const waiting = frameTimers.get(frame.outputId)
        if (waiting !== undefined) fx.clearTimer(waiting)
        frameTimers.delete(frame.outputId)
        failed.delete(frame.outputId)
        // each output clears its background once it has its own frame
        fx.clearBackground(frame.outputId)

        if (!failed.size) fx.chooseWindow(false)
        if (phase === "live") {
            stopTimer()
            setPhase("onAir")
        }
    }

    function retryFrames() {
        if (phase !== "live" && phase !== "onAir") return
        failed = new Set()
        fx.chooseWindow(false)
        targets.forEach((outputId) => {
            if (!ready.has(outputId)) waitForFrame(outputId)
        })
    }

    function cancel() {
        if (phase === "idle" && !token) return
        const before = phase
        stopTimer()
        clearFrameTimers()
        fx.chooseWindow(false)
        token = ""
        setPhase("idle")
        fx.resetState()
        // an on-air deck keeps running like before (clear does not close the app)
        if (before === "booting" || before === "live") fx.stop()
    }

    return {
        phase: () => phase,
        path: () => path,
        token: () => token,
        launch,
        onState,
        onFrame,
        retryFrames,
        cancel,
        cancelUnless: (keep) => {
            if (path !== keep) cancel()
        }
    }
}

// the app's launch, registered by pptLaunchInstance.ts (kept apart so output code can cancel without importing the stores)
let active: PptLaunch | null = null
export function setActivePptLaunch(launch: PptLaunch | null) {
    active = launch
}
export function cancelPptLaunch() {
    active?.cancel()
}
export function cancelPptLaunchUnless(path: string) {
    active?.cancelUnless(path)
}
