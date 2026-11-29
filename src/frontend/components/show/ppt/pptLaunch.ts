import { isPptLive } from "../../../../common/presentation/pptRemoteState"

// Lifecycle of a Controller-mode deck: idle -> booting -> live (waiting for the output's first frame) -> on air -> idle.
// Launching never changes the output. The ppt slide is put on the output only when the deck is live, and the background
// is cleared only when the OUTPUT window has a frame. Effects are injected so every transition can be tested.

export type LaunchPhase = "idle" | "booting" | "live" | "onAir"

export interface LaunchEffects {
    newToken(): string
    start(request: { path: string; program: string; token: string }): void
    stop(): void
    showSlide(path: string, name: string): void
    clearBackground(): void
    alert(message: string): void
    setTimer(run: () => void, ms: number): unknown
    clearTimer(handle: unknown): void
    onPhase?(phase: LaunchPhase): void
}

export interface LaunchOptions {
    bootMs?: number
    frameMs?: number
}

export interface PptLaunch {
    phase(): LaunchPhase
    path(): string
    launch(path: string, program: string, name: string): void
    /** returns whether the app may store this state as the current presentation data */
    onState(data: any): boolean
    /** the output window drew its first frame of the deck's window capture */
    onFrame(path: string): void
    /** clear, clear all, another show or stop: ends a launch that is not on air yet */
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

    function setPhase(next: LaunchPhase) {
        phase = next
        fx.onPhase?.(next)
    }
    function stopTimer() {
        if (timer !== null) fx.clearTimer(timer)
        timer = null
    }
    function startTimer(run: () => void, ms: number) {
        stopTimer()
        timer = fx.setTimer(run, ms)
    }

    function launch(nextPath: string, program: string, nextName: string) {
        // a restart follows the same rules: the old output stays on air until the new deck has a frame
        stopTimer()
        token = fx.newToken()
        path = nextPath
        name = nextName
        setPhase("booting")
        fx.start({ path, program, token })

        startTimer(() => {
            if (phase !== "booting") return
            timer = null
            fx.alert("The presentation app did not start in time. Try again, or open the file in PowerPoint or Keynote first.")
            fx.stop()
            setPhase("idle")
        }, bootMs)
    }

    function onState(data: any) {
        // a state without a live deck is always safe to store (it only turns controls off)
        if (!isPptLive(data)) return true
        if (phase === "idle" || data.token !== token || data.id !== path) return false

        if (phase === "booting") {
            stopTimer()
            setPhase("live")
            fx.showSlide(path, name)
            startTimer(() => {
                if (phase !== "live") return
                timer = null
                fx.alert("The presentation window could not be captured. Choose the window in the preview. The output keeps its previous content.")
            }, frameMs)
        }
        return true
    }

    function onFrame(framePath: string) {
        if (phase !== "live" || framePath !== path) return
        stopTimer()
        setPhase("onAir")
        fx.clearBackground()
    }

    function cancel() {
        if (phase === "idle") return
        const before = phase
        stopTimer()
        token = ""
        setPhase("idle")
        // an on-air deck keeps running like before (clear does not close the app)
        if (before !== "onAir") fx.stop()
    }

    return {
        phase: () => phase,
        path: () => path,
        launch,
        onState,
        onFrame,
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
