import { isPptLive } from "../../../../common/presentation/pptRemoteState"

// Lifecycle of a Controller-mode deck: idle -> booting -> on air -> idle.
// PowerPoint replaces FreeShow on the projector, so the deck is on air as soon as PowerPoint reports a viewing show. Launching
// does not change the output before that. The output window's capture of the show is a best effort preview: its first frame only
// lets that output drop its old background. Effects are injected so every transition can be tested.

export type LaunchPhase = "idle" | "booting" | "onAir"

export interface LaunchEffects {
    newToken(): string
    /** the first active output: PowerPoint is placed on its display and the ppt slide goes only there */
    targetOutput(): string
    start(request: { path: string; program: string; token: string; outputId: string }): void
    /** stop the deck of this launch (the token is sent along: another launch's deck is never touched) */
    stop(token: string): void
    /** put the ppt slide (carrying the launch token) on the target output only */
    showSlide(path: string, name: string, token: string, outputId: string): void
    clearBackground(outputId: string): void
    /** forget the presentation data (no live deck) */
    resetState(): void
    alert(message: string): void
    setTimer(run: () => void, ms: number): unknown
    clearTimer(handle: unknown): void
    onPhase?(phase: LaunchPhase): void
}

export interface LaunchOptions {
    bootMs?: number
}

export interface PptFrame {
    path: string
    outputId: string
    token: string
}

export interface PptLaunch {
    phase(): LaunchPhase
    path(): string
    /** the output the deck belongs to (empty when no launch) */
    target(): string
    /** token of the current launch, empty when idle */
    token(): string
    launch(path: string, program: string, name: string): void
    /** returns whether the app may store this state as the current presentation data */
    onState(data: any): boolean
    /** an output window drew its first frame of the deck's window capture */
    onFrame(frame: PptFrame): void
    /** clear, clear all, another show or stop: ends a launch */
    cancel(): void
    cancelUnless(path: string): void
    /** the operator moved to another item: only a launch that is still booting is cancelled, a deck that is on air keeps running */
    cancelBootingUnless(path: string): void
}

export function createPptLaunch(fx: LaunchEffects, options: LaunchOptions = {}): PptLaunch {
    const bootMs = options.bootMs ?? 30000

    let phase: LaunchPhase = "idle"
    let token = ""
    let path = ""
    let name = ""
    let timer: unknown = null
    let target = ""
    let ready = new Set<string>()

    function setPhase(next: LaunchPhase) {
        phase = next
        fx.onPhase?.(next)
    }
    function stopTimer() {
        if (timer !== null) fx.clearTimer(timer)
        timer = null
    }

    function launch(nextPath: string, program: string, nextName: string) {
        stopTimer()
        token = fx.newToken()
        path = nextPath
        name = nextName
        target = fx.targetOutput()
        ready = new Set()
        setPhase("booting")
        fx.start({ path, program, token, outputId: target })

        timer = fx.setTimer(() => {
            if (phase !== "booting") return
            timer = null
            fx.alert("The presentation app did not start in time. Try again, or open the file in PowerPoint first.")
            fx.stop(token)
            fx.resetState()
            token = ""
            setPhase("idle")
        }, bootMs)
    }

    function onState(data: any) {
        if (!data) return false

        // A live state needs a running launch of this token and deck. Nothing is made live without the launch phase: with no launch
        // at all (an unknown or ended token) Electron is asked to stop that show. While another launch runs a stray state is just
        // ignored (Electron never publishes live for a session that ended).
        if (isPptLive(data) && (!token || data.token !== token || data.id !== path || phase === "idle")) {
            if (phase === "idle") fx.stop(data.token)
            return false
        }
        // every other state must belong to the current launch
        if (!token || data.token !== token) return false

        const live = isPptLive(data)

        // a not-live state while idle only clears data
        if (phase === "idle") return true

        if (!live) {
            // the deck ended or stopped answering: the slide stays like after a manual stop until the operator clears it
            if (phase === "onAir") setPhase("idle")
            return true
        }

        if (phase === "booting") {
            // PowerPoint is on the projector now and the audience sees it directly: nothing waits for a captured frame
            stopTimer()
            fx.showSlide(path, name, token, target)
            ready = new Set()
            setPhase("onAir")
        }
        return true
    }

    // The capture of the PowerPoint window in an output is a preview (Remote thumbnail, OutputShow): when its first frame comes,
    // that output drops the old background. It is best effort, a missing frame changes nothing.
    function onFrame(frame: PptFrame) {
        if (phase !== "onAir") return
        if (frame.token !== token || frame.path !== path || frame.outputId !== target || ready.has(frame.outputId)) return

        ready.add(frame.outputId)
        fx.clearBackground(frame.outputId)
    }

    function cancel() {
        if (phase === "idle" && !token) return
        const before = phase
        const old = token
        stopTimer()
        token = ""
        target = ""
        setPhase("idle")
        fx.resetState()
        // a deck that is starting or running is stopped: PowerPoint is fullscreen on the projector, and replacing the slide or
        // clearing the output must not leave it there
        if (before !== "idle") fx.stop(old)
    }

    return {
        phase: () => phase,
        path: () => path,
        target: () => target,
        token: () => token,
        launch,
        onState,
        onFrame,
        cancel,
        cancelUnless: (keep) => {
            if (path !== keep) cancel()
        },
        cancelBootingUnless: (keep) => {
            if (phase === "booting" && path !== keep) cancel()
        }
    }
}

// the app's launch, registered by pptLaunchInstance.ts (kept apart so output code can cancel without importing the stores)
let active: PptLaunch | null = null
export function setActivePptLaunch(launch: PptLaunch | null) {
    active = launch
}
export function pptLaunchTarget() {
    return active?.target() || ""
}
export function isPptLaunchBooting() {
    return active?.phase() === "booting"
}
export function cancelPptLaunch() {
    active?.cancel()
}
export function cancelPptBootingUnless(path: string) {
    active?.cancelBootingUnless(path)
}
export function cancelPptLaunchUnless(path: string) {
    active?.cancelUnless(path)
}

/** Clear and Clear all stop a deck by what runs, not by what the output shows: a ppt slide on the output, or a live presentation state. */
export function deckNeedsStop(outputShowsPpt: boolean, presentationData: unknown) {
    return outputShowsPpt || isPptLive(presentationData)
}

/**
 * A slide written to these outputs affects the deck only when they include the deck's TARGET output (the projector) and the deck is
 * on it (or a launch is still booting). Lyrics for a second screen leave the deck alone, lyrics for all outputs stop it.
 */
export function slideAffectsDeck(outputsData: { [id: string]: any }, writtenIds: string[], launchBooting: boolean, targetId: string) {
    if (!targetId || !writtenIds.includes(targetId)) return false
    return launchBooting || outputsData?.[targetId]?.out?.slide?.type === "ppt"
}
