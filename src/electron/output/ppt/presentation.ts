import os from "os"
import { getMainWindow } from "../.."
import { isKeynote, KEYNOTE_UNSUPPORTED } from "../../../common/presentation/keynote"
import { ToMain } from "../../../types/IPC/ToMain"
import { sendToMain } from "../../IPC/main"
import { closeDeck } from "./closeDeck"
import { cleanupDeckCopies, cleanupSlideImages, createDeckCopy, getSlideImageFolder } from "./deckCopy"
import { waitForRendererIdle } from "../../data/pdfRenderScheduler"
import { SlideImages } from "./slideImages"
import { compareDeck, readDeckInfo } from "./deckInfo"
import { safeCopyToken } from "../../../common/presentation/copyName"
import { MacPowerPoint } from "./macPowerPoint"
import { cleanupPdfContainer } from "./pdfContainer"
import { countPdfPages, renderPdfPagePng } from "./pdfPageRenderer"
import { chooseProjector } from "./projector"
import { getDisplayStatePath, getProjectorDeps } from "./projectorElectron"
import { clearDisplayState, recoverDisplay, saveDisplayState } from "./displayRecovery"
import { WinPowerPoint } from "./winPowerPoint"
import { OutputHelper } from "../OutputHelper"
import { endOutputHandoff, setOutputHandoff } from "../helpers/OutputHandoff"
import { OutputValues } from "../helpers/OutputValues"

// PowerPoint only: Keynote is not supported in Controller mode (see common/presentation/keynote.ts)
const connectors = {
    darwin: ["PowerPoint"],
    win32: ["PowerPoint"]
}

// what presentation.ts needs from a connector (winPowerPoint.ts and macPowerPoint.ts)
interface Deck {
    stat(): Promise<any>
    info(): Promise<any>
    boot(path: string): Promise<any>
    open(path: string): Promise<any>
    start(): Promise<any>
    stop(): Promise<any>
    next(): Promise<any>
    prev(): Promise<any>
    close(path?: string): Promise<any>
    first(): Promise<any>
    last(): Promise<any>
    end(): void
    /** Windows: the display (device name) that holds a rectangle, PowerPoint's slideshow monitor, and putting it back */
    displayFor?(rect: { x: number; y: number; width: number; height: number }): Promise<string | null>
    setDisplay?(device: string): Promise<string | null>
    restoreDisplay?(previous: string | null): Promise<unknown>
    /** macOS: move the slide show window onto a display (the show starts fullscreen on the display PowerPoint chooses) */
    placeShow?(rect: { x: number; y: number; width: number; height: number }): Promise<unknown>
    /** export slide `index` (1 based) as a PNG file, when nothing else waits for the connector */
    exportSlide?(index: number, file: string, isActive?: () => boolean): Promise<void>
    /** macOS boot: only what is needed before START (PowerPoint's PDF export, short timeout), never page rendering */
    prepareSlideImages?(): Promise<void>
    /** an export is running now (it can delay other requests) */
    isExporting?(): boolean
    /** app quit: ends the connector process (Windows) */
    dispose?(immediate?: boolean): Promise<void>
}

// copies left by an earlier session
void cleanupDeckCopies()
void cleanupSlideImages()
// macOS: our own folder in PowerPoint's container (the PDF of a deck for the slide pictures)
if (process.platform === "darwin") void cleanupPdfContainer()

// a crash while a deck changed PowerPoint's slideshow screen: put the user's own setting back (Windows only)
if (process.platform === "win32") {
    void recoverDisplay(getDisplayStatePath(), async (original) => {
        const connector = new WinPowerPoint()
        try {
            await connector.restoreDisplay(original)
        } finally {
            connector.end()
        }
    })
}

export function getPresentationApplications() {
    const list: string[] = (connectors as any)[os.platform()] || []
    return list
}

// tell the app there is no live deck, so controls and the Remote stop using old state
function sendClearedState() {
    // the session of this launch is over, by any route (failed start, Stop, Clear, replacement, quit)
    sessionState = "ended"
    stopSlideImages()
    generation++
    lastInfo = emptyInfo
    if (stateUpdater) clearTimeout(stateUpdater)
    publish({})
    void releaseProjector()
}

// every state carries the launch token of the app that started this deck, so the app can ignore states of other launches
let launchToken = ""
// Slide pictures of the live deck: exported one at a time, published with the state (file paths, only the main process reads them)
let slideImages: SlideImages | null = null
let lastState: { id: string; stat: any; info: any } | null = null
function currentImages(stat?: any) {
    // the end screen has no picture
    if (stat?.ended) return { current: null, next: null }
    return { current: slideImages?.current() ?? null, next: slideImages?.next() ?? null }
}
// a picture was exported: publish the state again with the new paths
function republishImages() {
    if (lastState && sessionState === "live") publish({ ...lastState, images: currentImages(lastState.stat) })
}
// Background exports run only 3 s after the last step (the clicker comes first) and only once the show runs.
let imagesAllowed = false
function ensureSlideImages(show: Deck, slides: number) {
    if (!show.exportSlide) return null
    if (!slideImages) {
        const token = launchToken
        const images: SlideImages = new SlideImages(
            getSlideImageFolder(token),
            // the session lives while this SlideImages is the current one (Stop, Clear and a new launch replace or end it)
            (index, file) => show.exportSlide!(index, file, () => slideImages === images && token === launchToken),
            () => {
                if (token === launchToken) republishImages()
            },
            () => imagesAllowed && Date.now() - lastActivityAt >= 3000,
            undefined,
            // Windows keeps the v1.16.1 timing (service PC); this runs on Mac only.
            // The renderer-idle backoff belongs to the macOS PDF route (the shared PDF renderer); Windows exports through COM and has no PDF
            // scheduler, so a cancelled export is tried again after the 3 s quiet period, as in v1.16.1. Cancellable: Stop and Clear end the wait.
            process.platform === "darwin" ? (signal) => waitForRendererIdle(signal) : undefined
        )
        slideImages = images
    }
    slideImages.setSlides(slides)
    return slideImages
}
function startSlideImages(show: Deck, slides: number, position: number) {
    // the position first, so the first export is the slide that is showing
    ensureSlideImages(show, slides)?.setPosition(position)
}
/** During boot, before the show starts and nobody waits: the first two slides (the current one and the next) get their pictures. */
async function primeSlideImages(show: Deck) {
    if (!show.exportSlide) return
    // macOS: the boot never waits for page rendering (the shared PDF renderer can be busy with an import): the pictures follow after START
    if (show.prepareSlideImages) {
        await show.prepareSlideImages().catch(() => {})
        return
    }
    let slides = 0
    try {
        slides = Number((await withTimeout(show.stat()))?.slides)
    } catch {
        return
    }
    if (!(slides > 0)) return
    await ensureSlideImages(show, slides)?.prime([1, 2])
}
function stopSlideImages() {
    imagesAllowed = false
    slideImages?.stop()
    slideImages = null
    lastState = null
    void cleanupSlideImages()
    if (process.platform === "darwin") void cleanupPdfContainer()
}

// One way only: booting -> live -> ended. A session that ended can never become live again, whatever a later poll reports.
let sessionState: "idle" | "booting" | "live" | "ended" = "idle"
function publish(state: { id?: string; stat?: any; info?: any; images?: { current: string | null; next: string | null } }) {
    sendToMain(ToMain.PRESENTATION_STATE, { ...state, token: launchToken } as any)
}

// While a deck runs PowerPoint replaces FreeShow on the projector: the output windows on that display lose "always on top" so
// PowerPoint is in front, and PowerPoint's slideshow monitor is set to that display. Both are put back when the show ends.
let alwaysOnTopDisabled: string[] = []
let launchOutputId = ""
let displayShow: Deck | null = null
let previousDisplay: string | null = null
let displayChanged = false
let releasing: Promise<void> | null = null
// the launch that owns the current handoff: only it (and the session ending calls) may release the projector
let handoffOwner = -1
// counts the launches: a poll belongs to the launch that scheduled it and does nothing once another launch began
let launchSerial = 0

/** Pick the projector, set PowerPoint's monitor and put FreeShow's output behind it. false (after an alert) when it cannot be done. */
async function takeProjector(show: Deck): Promise<boolean> {
    // macOS: the show cannot be told a display, it is moved there after it starts (placeShow)
    if (show.placeShow) return takeProjectorMac()
    if (!show.displayFor || !show.setDisplay) return true

    const choice = chooseProjector(launchOutputId || undefined, getProjectorDeps())
    if (!choice.ok) {
        sendToMain(ToMain.ALERT, choice.reason)
        return false
    }

    let device: string | null = null
    try {
        device = await show.displayFor(choice.rect)
    } catch (err) {
        console.error("DISPLAY", err)
    }
    if (!device) {
        sendToMain(ToMain.ALERT, "The screen of the output could not be determined, so the presentation was not started.")
        return false
    }

    try {
        const before = (await show.setDisplay(device)) ?? null
        // the user's own value is saved ONCE per session: a restart (while the first show still runs) would read the projector value
        if (!displayChanged) {
            previousDisplay = before
            void saveDisplayState(getDisplayStatePath(), { original: before })
        }
        displayShow = show
        displayChanged = true
        handoffOwner = launchSerial
    } catch (err) {
        console.error("DISPLAY", err)
        sendToMain(ToMain.ALERT, "PowerPoint's slideshow screen could not be set: " + String(err))
        return false
    }

    enrollOutputs(choice.outputIds)
    return true
}

/** PowerPoint must be in front of FreeShow's output on the projector: the outputs on its display are handed off. */
function enrollOutputs(outputIds: string[]) {
    OutputHelper.getAllOutputs().forEach((output) => {
        if (!outputIds.includes(output.id) || alwaysOnTopDisabled.includes(output.id)) return
        // every output on this display is enrolled, also one configured off: a later switch to "on" is remembered, not applied
        const configured = output.window.isAlwaysOnTop()
        // off first (applied normally), then the handoff starts: from now on nothing puts the output above the deck
        if (configured) OutputValues.updateValue({ id: output.id, key: "alwaysOnTop", value: false })
        setOutputHandoff(output.id, true, configured)
        alwaysOnTopDisabled.push(output.id)
    })
}

// where the macOS show goes once it started (the display of the target output, points)
let pendingPlacement: { x: number; y: number; width: number; height: number } | null = null

/**
 * macOS: choose the display of the target output and hand its outputs off. Electron's display bounds (points, origin at the top left of
 * the primary display) are the coordinates of the slide show window's position and size in AppleScript, so no conversion is needed.
 * There is no display registry to change or restore. Never covers the operator's display.
 */
async function takeProjectorMac(): Promise<boolean> {
    pendingPlacement = null
    const choice = chooseProjector(launchOutputId || undefined, getProjectorDeps())
    if (!choice.ok) {
        if (choice.code === "no-output") {
            // nothing to place on: the show runs on the primary display
            sendToMain(ToMain.ALERT, choice.reason + " The presentation runs on the main display.")
            return true
        }
        sendToMain(ToMain.ALERT, choice.reason)
        return false
    }

    pendingPlacement = choice.rect
    handoffOwner = launchSerial
    enrollOutputs(choice.outputIds)
    return true
}

/** The show ended, stopped, was cleared or the app quits: FreeShow's outputs go back on top and PowerPoint's monitor is restored. */
function releaseProjector(owner?: number): Promise<void> {
    // a poll of an older launch must not release the handoff of the current one
    if (owner !== undefined && owner !== handoffOwner) return Promise.resolve()
    if (releasing) return releasing

    const ids = alwaysOnTopDisabled
    alwaysOnTopDisabled = []
    ids.forEach((id) => {
        // the value the operator configured during the handoff wins, else the output goes back on top
        const configured = endOutputHandoff(id)
        OutputValues.updateValue({ id, key: "alwaysOnTop", value: configured ?? true })
    })

    if (!displayChanged) return Promise.resolve()
    const show = displayShow
    const previous = previousDisplay
    displayChanged = false
    displayShow = null
    previousDisplay = null

    releasing = (async () => {
        try {
            await show?.restoreDisplay?.(previous)
            void clearDisplayState(getDisplayStatePath())
        } catch (err) {
            // the file stays, the next app start restores it
            console.info("Could not restore the slideshow screen", err)
        } finally {
            releasing = null
        }
    })()
    return releasing
}

let starting = false
// a start or stop that arrives while a start is running is kept and run when it ends, never dropped
let pendingStart: { path: string; program: string; token?: string; outputId?: string } | null = null
let stopQueued = false
export async function startSlideshow(data: { path: string; program: string; token?: string; outputId?: string }) {
    if (closing || starting) {
        // kept and run when the current start or close ends. A stop that is already queued for the deck that is booting stays: only a
        // real start resets it, otherwise a queued launch would hide the stop of the one that boots.
        pendingStart = data
        return
    }
    launchToken = data.token || ""
    sessionState = "booting"
    strayAttempts = 0
    if (isKeynote(data.program, data.path)) {
        sendToMain(ToMain.ALERT, KEYNOTE_UNSUPPORTED)
        sendClearedState()
        return
    }
    launchSerial++
    // the poll of the previous launch is over: it must not fire into this boot
    if (stateUpdater) clearTimeout(stateUpdater)
    stateUpdater = null
    starting = true
    stopQueued = false
    launchOutputId = data.outputId || ""

    try {
        await initPresentation(
            data.path,
            String(data.program || "PowerPoint")
                .toLowerCase()
                .replaceAll(" ", "")
        )
    } catch (err) {
        console.error("START SLIDESHOW", err)
        sendToMain(ToMain.ALERT, String(err))
        sendClearedState()
    } finally {
        // never stay stuck on any exit path
        starting = false
    }

    if (pendingStart) {
        const next = pendingStart
        pendingStart = null
        return startSlideshow(next)
    }
    if (stopQueued) {
        stopQueued = false
        stopSlideshow()
    }
}

let closing = false
function stopSlideshow() {
    if (!currentSlideshow || closing || starting) return
    closing = true
    generation++
    if (stateUpdater) clearTimeout(stateUpdater)

    currentSlideshow
        .stop()
        // closing does not work, so leave it open to remove confusion
        // .then(() => currentSlideshow!.close())
        // .then(() => currentSlideshow!.quit())
        .then(end)
        .catch((err) => {
            if (err !== "still no running slideshow" && err !== "still no active presentation") {
                console.error("Error when closing:", err)
            }
            end()
        })
    // .done()

    async function end() {
        // only when the show is really gone FreeShow's outputs go back on top and PowerPoint's slideshow screen is restored
        await confirmShowGone(currentSlideshow)
        await releaseProjector()
        try {
            currentSlideshow!.end()
        } catch (err) {
            console.error("Error when ending:", err)
        }

        currentSlideshow = null
        closing = false
        openedPresentation = ""
        sendClearedState()
        // the copy stays loaded in the presentation app (so the next launch can close it), older copies go
        void cleanupDeckCopies(loadedPath)

        if (pendingStart) {
            const next = pendingStart
            pendingStart = null
            void startSlideshow(next)
        }
    }
}

let currentSlideshow: Deck | null = null
// the deck the app asked for (the id of the published state) and the managed copy that is loaded in the presentation app
let openedPresentation = ""
let loadedPath = ""
async function initPresentation(path: string, program = "powerpoint") {
    generation++
    // the pictures of an earlier launch go with it
    stopSlideImages()
    lastInfo = emptyInfo
    lastKnownPosition = 1
    lastRawPosition = null
    lastStepAt = 0
    lastActivityAt = 0
    if (currentSlideshow) {
        try {
            await currentSlideshow.stop()
            // closing does not work, so leave it open to remove confusion
            // if (openedPresentation !== path) {
            //     await currentSlideshow.close()
            // }
            // await currentSlideshow.quit()
        } catch (err) {
            if (err !== "still no running slideshow" && err !== "still no active presentation") {
                console.error("CLOSE", err)
            }
        }
    }

    try {
        // a connector of an earlier launch is finished first (the Windows one is a PowerShell process)
        try {
            currentSlideshow?.end()
        } catch {
            // already ended
        }

        if (process.platform === "darwin") {
            // our own connector: the package's Mac connector cannot open decks and plays presentations[0]
            currentSlideshow = new MacPowerPoint(undefined, { token: safeCopyToken(launchToken) || "x", renderPage: renderPdfPagePng, countPages: countPdfPages })
        } else if (process.platform === "win32") {
            // our own connector: the package's Windows connector breaks on quotes in notes, loses non-ANSI text and plays ActivePresentation
            currentSlideshow = new WinPowerPoint()
        } else {
            throw new Error("unsupported platform")
        }
    } catch (err) {
        if ((err as Error).message.includes("unsupported platform")) {
            sendToMain(ToMain.ALERT, "Presentation app could not start, try opening it manually!")
        } else {
            console.error("INIT", err)
            sendToMain(ToMain.ALERT, String(err))
        }

        starting = false
        sendClearedState()
        return
    }

    try {
        await currentSlideshow.boot(path)
    } catch (err) {
        console.error("BOOT", err)
        if (err === "application still not running") {
            sendToMain(ToMain.ALERT, "Presentation app could not start, try opening it manually!")
        } else {
            sendToMain(ToMain.ALERT, String(err))
        }
    }

    // play a managed copy, never the original deck (see deckCopy.ts)
    let copyPath = ""
    try {
        copyPath = await createDeckCopy(path, launchToken)
    } catch (err) {
        console.error("COPY", err)
        sendToMain(ToMain.ALERT, "The presentation could not be prepared: " + String(err))
        starting = false
        sendClearedState()
        return
    }

    // another copy is still loaded (it stays loaded after Stop): close it first, the macOS connector refuses OPEN then and START would play the old deck
    if (loadedPath) {
        const previous = loadedPath
        loadedPath = ""
        await closeCopy(currentSlideshow, program, previous)
    }

    try {
        await currentSlideshow.open(copyPath)
    } catch (err) {
        // never start when the deck did not open: the active document could be another deck
        console.error("OPEN", err)
        if (err === "Something went wrong with the presentation controller") {
            sendToMain(ToMain.ALERT, "Presentation app could not start, try opening it manually!")
        } else {
            sendToMain(ToMain.ALERT, String(err))
        }

        void cleanupDeckCopies()
        starting = false
        sendClearedState()
        return
    }
    loadedPath = copyPath
    void cleanupDeckCopies(copyPath)

    // Clear (a stop) or a newer launch arrived while the deck was opening: do not start it, or the canceled show appears full screen
    if (await cancelledDuringBoot(currentSlideshow, program, copyPath)) return

    openedPresentation = path

    // PowerPoint replaces FreeShow on the projector: choose that display first, never start on another one
    if (!(await takeProjector(currentSlideshow))) {
        await closeCopy(currentSlideshow, program, copyPath)
        loadedPath = ""
        starting = false
        openedPresentation = ""
        sendClearedState()
        return
    }
    if (await cancelledDuringBoot(currentSlideshow, program, copyPath)) return

    // the first pictures are made now, while nobody is waiting for the show yet
    await primeSlideImages(currentSlideshow)

    // the last look before START: a Clear or a newer launch during the exports ends the session without a show
    if (await cancelledDuringBoot(currentSlideshow, program, copyPath)) return

    try {
        await currentSlideshow.start()
    } catch (err) {
        console.error("START", err)
        if (err === "still no active presentation") {
            sendToMain(ToMain.ALERT, "Could not start presentation, please open it manually and try again!")
        } else {
            sendToMain(ToMain.ALERT, String(err))
        }

        starting = false
        sendClearedState()
        return
    }

    // macOS: PowerPoint chose its own display, the show goes to the target output's display now
    if (pendingPlacement && currentSlideshow.placeShow) {
        const rect = pendingPlacement
        pendingPlacement = null
        try {
            await currentSlideshow.placeShow(rect)
        } catch (err) {
            // never leave a show on the operator's display
            console.error("PLACE", err)
            sendToMain(ToMain.ALERT, "The presentation could not be moved to the output's screen: " + String(err))
            await stopAfterFailedPlacement(currentSlideshow)
            await releaseProjector(handoffOwner)
            starting = false
            openedPresentation = ""
            sendClearedState()
            return
        }
    }

    // the show runs: the other pictures follow later, after a quiet moment
    imagesAllowed = true
    lastActivityAt = Date.now()

    // a stop or newer start is waiting: run it now, without polling the old deck first
    if (stopQueued || pendingStart) return

    // the app must really play this deck: Windows OPEN reports success before the file is loaded and START plays the active document
    if (!(await verifyDeck(copyPath))) {
        sendToMain(ToMain.ALERT, "PowerPoint is showing a different presentation")
        try {
            await currentSlideshow.stop()
        } catch {
            // already stopped
        }
        starting = false
        openedPresentation = ""
        sendClearedState()
        return
    }

    // focus on main window instead of PowerPoint window (seemingly not working)
    getMainWindow()?.focus()

    starting = false
    await updateState()
}

/**
 * Checked after every await of the boot sequence (open, projector, pictures) right before START: a stop or a newer launch that arrived
 * meanwhile ends this session. Nothing is started, our copy is closed (for a stop) and the session goes idle. true when it was cancelled.
 */
async function cancelledDuringBoot(show: Deck, program: string, copyPath: string): Promise<boolean> {
    if (!stopQueued && !pendingStart) return false

    if (stopQueued) {
        stopQueued = false
        loadedPath = ""
        await closeCopy(show, program, copyPath)
        starting = false
        sendClearedState()
    }
    // a newer launch closes our copy itself when it runs
    return true
}

// macOS: our own close that never saves. Elsewhere the connector closes the copy it is given (it is our copy, saving does not matter).
async function closeCopy(show: Deck, program: string, copyPath: string) {
    try {
        if (process.platform === "darwin") await closeDeck(program, copyPath)
        else await show.close(copyPath)
    } catch (err) {
        if (err !== "still no active presentation" && !String(err).includes("No presentation loaded") && err !== "application still not running") console.error("CLOSE", err)
    }
}

async function verifyDeck(copyPath: string) {
    const show = currentSlideshow
    if (!show) return true

    const expected = await readDeckInfo(copyPath)
    // formats that cannot be read (ppt, pps, pot, odp, key) are not verified
    if (!expected) return true

    // a stat that fails or reports no slides yet is a deck that is still loading: ask again (3 times over 1.5 s) before judging
    let stat: any = null
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const answer = await withTimeout(show.stat())
            if (Number(answer?.slides) > 0) {
                stat = answer
                break
            }
        } catch {
            // transient: try again
        }
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500))
    }
    // no usable answer: the state polling reports it, a deck that cannot be judged is not stopped
    if (!stat) return true

    let titles: unknown = []
    try {
        titles = (await withTimeout(show.info()))?.titles
    } catch {
        // titles are optional, the slide count still counts
    }

    const result = compareDeck(expected, { slides: stat?.slides, titles })
    if (!result.ok) console.info("DECK MISMATCH", result.reason)
    return result.ok
}

// prevent rapid changes
let navigationTimeout: NodeJS.Timeout | null = null
const navigationWait = 50
// positions of the running show: the last real one is kept for display while PowerPoint reads 0 during a transition
let lastKnownPosition = 1
let lastRawPosition: number | null = null
let lastStepAt = 0
// the last step or show start: background pictures wait 3 s after it
let lastActivityAt = 0

/** The position exactly as PowerPoint reported it (0 inside a transition), kept for the navigation guard (waitForStablePosition). */
function recordRawPosition(stat: any) {
    const raw = stat.position === null || stat.position === undefined ? null : Number(stat.position)
    lastRawPosition = raw
    return raw
}

/**
 * What PowerPoint reports while viewing: the end screen (position slides + 1 or State 5, or a null position) is `ended`, and
 * position 0 is a transition (about 1.7 s long) that keeps the last known position for display.
 */
export function normalizeStat(stat: any) {
    if (!stat || stat.state !== "viewing") return stat

    const slides = Number(stat.slides)
    const raw = recordRawPosition(stat)
    if (stat.ended === true || raw === null || (Number.isFinite(slides) && slides > 0 && raw > slides)) return { ...stat, position: null, ended: true, transitioning: false }
    if (raw === 0 || stat.transitioning === true) return { ...stat, position: lastKnownPosition, transitioning: true }

    lastKnownPosition = raw
    return { ...stat, transitioning: false }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A failed Stop must not put FreeShow back on top of a show that still runs: ask again (and stop again) until the show is gone
 * (stat not viewing, closed, or the connector dead). If it is still there, tell the operator, and put the output back anyway after 3 s.
 */
async function confirmShowGone(show: Deck | null) {
    if (!show) return
    const tries = 3
    for (let attempt = 0; attempt < tries; attempt++) {
        let stat: any
        try {
            stat = await withTimeout(show.stat())
        } catch {
            // the connector is dead or does not answer: nothing can confirm that the show is gone, FreeShow still goes back on top
            sendToMain(ToMain.ALERT, "PowerPoint may still be on the projector; press Esc on the PC")
            return
        }
        if (stat?.state !== "viewing") return
        if (attempt < tries - 1) {
            try {
                await withTimeout(show.stop())
            } catch {
                // asked again below
            }
            await sleep(500)
        }
    }
    sendToMain(ToMain.ALERT, "PowerPoint may still be on the projector; press Esc on the PC")
    await sleep(3000)
}

/**
 * The show could not be moved to the output's screen, so it must not stay on the operator's: stop it, check with stat that it is gone,
 * stop once more if not, and tell the operator when it still runs (FreeShow goes back on top after this either way).
 */
async function stopAfterFailedPlacement(show: Deck) {
    const gone = async () => {
        try {
            return (await withTimeout(show.stat()))?.state !== "viewing"
        } catch {
            // nothing can confirm it
            return false
        }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            await withTimeout(show.stop())
        } catch {
            // checked below
        }
        if (await gone()) return
    }
    sendToMain(ToMain.ALERT, "PowerPoint may still be showing; press Esc on the Mac")
}

/** Best effort: stop a show that should not be running and close our copy. FreeShow stays on top. Checked again in 5 s. */
let strayAttempts = 0
async function stopStrayShow(show: Deck, session: number) {
    // at most 3 cleanup attempts per session, then the operator is told once and polling for this session stops (FreeShow stays on top)
    if (strayAttempts >= 3) {
        sendToMain(ToMain.ALERT, "PowerPoint is still showing the old deck; close it on the PC")
        return
    }
    strayAttempts++
    try {
        await withTimeout(show.stop())
    } catch {
        // asked again at the next poll
    }
    if (session !== generation) return
    if (loadedPath) await closeCopy(show, "powerpoint", loadedPath)
    if (session !== generation) return
    schedulePoll(5000)
}

/** The connector died or polls fail while a deck runs: respawn (the next request does it) and attach by path for about 5 s. */
async function reconnectShow(show: Deck, session: number) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
        if (session !== generation) return false
        try {
            const stat = await withTimeout(show.stat())
            return stat?.state === "viewing"
        } catch {
            await sleep(1000)
        }
    }
    return false
}

// A Next or Previous sent during a transition is swallowed by PowerPoint: wait (stat every 150 ms, at most 2.5 s) until the
// position is not 0 again. Several presses that arrive meanwhile are dropped by `navigating`, so they collapse into one.
async function waitForStablePosition(show: Deck) {
    if (lastRawPosition !== 0 && Date.now() - lastStepAt >= 2000) return

    const deadline = Date.now() + 2500
    while (Date.now() < deadline) {
        try {
            const answer = await withTimeout(show.stat())
            lastRawPosition = answer?.position === null || answer?.position === undefined ? null : Number(answer.position)
        } catch {
            return
        }
        if (lastRawPosition !== 0) return
        await sleep(150)
    }
}

let navigating = false
async function navigate(step: (show: Deck) => Promise<unknown>) {
    // set before the await so a second call during it is ignored
    if (navigating || navigationTimeout) return
    navigating = true
    // the pictures wait for a quiet moment
    lastActivityAt = Date.now()

    try {
        await waitForStablePosition(currentSlideshow!)
        await step(currentSlideshow!)
        lastStepAt = Date.now()
    } finally {
        navigating = false
        navigationTimeout = setTimeout(() => {
            navigationTimeout = null
        }, navigationWait)
    }
}

const presentationActions = {
    // no end check on next: click animations on the last slide still need to advance
    next: () => navigate((show) => show.next()),
    previous: () => navigate((show) => show.prev()),
    // WIP black screen not working
    // black: () => {
    //     if (isPaused) currentSlideshow!.resume()
    //     else currentSlideshow!.pause()

    //     isPaused = !isPaused
    // },
    first: () => currentSlideshow!.first(),
    last: () => currentSlideshow!.last(),
    // goto: (index: number) => currentSlideshow!.goto(index),
    stop: () => stopSlideshow()
}

const stepActions = ["next", "previous", "first", "last", "goto"]

export async function presentationControl(data: { action: string; token?: string }) {
    // the launch this call belongs to is fixed before any await
    const serial = launchSerial
    const isStep = stepActions.includes(data.action)

    // A step is for the live session of its own launch and nothing else: a stale token (the operator started another deck while a
    // controller still showed the old one) or a session that is not live is dropped silently, with no connector call, no poll and
    // no state. A stop of another launch is dropped too: that deck is already gone, the current one is not touched.
    if (isStep && (!data.token || data.token !== launchToken || sessionState !== "live")) return
    // a stop for a launch that is only queued (it waits for the old deck to close or the start to finish) cancels that launch
    if (data.action === "stop" && data.token && pendingStart?.token === data.token) {
        pendingStart = null
        return
    }
    if (data.action === "stop" && data.token && data.token !== launchToken) return

    if (data.action === "stop" && (starting || closing)) {
        pendingStart = null
        // while closing, the stop is already happening
        if (starting) stopQueued = true
        return
    }
    if (!currentSlideshow) return

    try {
        if (data.action in presentationActions) await presentationActions[data.action as keyof typeof presentationActions]()
        else console.error("MISSING PRESENTATION CONTROL")
    } catch (err) {
        console.error("Could not execute action:", err)
    }

    // the poll for this action belongs to the launch the action was for
    // Windows keeps the v1.16.1 timing (service PC); this runs on Mac only: the re-poll inside a fade (settleAfterStep) is not asked for there
    setTimeout(() => updateState(serial, isStep && process.platform === "darwin"))
}

let stateUpdater: NodeJS.Timeout | null = null
function schedulePoll(ms: number, serial: number = launchSerial) {
    if (stateUpdater) clearTimeout(stateUpdater)
    stateUpdater = setTimeout(() => updateState(serial), ms)
}
// a stalled poll must not block the next one or a stop
const pollTimeout = 4000
function withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout
    const timeout = new Promise<never>((_resolve, reject) => {
        // a request can wait behind one slide export (6 s): the connector gives it that time, so this must not be shorter
        timer = setTimeout(() => reject("presentation app did not answer"), pollTimeout + (currentSlideshow?.exportSlide ? 6000 : 0))
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
// changes when a session starts or ends, so a poll that was already running cannot publish old state
let generation = 0
const emptyInfo = { titles: [] as string[], notes: [] as string[] }
let lastInfo: { titles: string[]; notes: string[] } = emptyInfo
// a poll that reads 0 (or says it is transitioning) while viewing is inside a transition, not on a slide
const inTransition = (stat: any) => stat?.state === "viewing" && stat.ended !== true && (stat.transitioning === true || Number(stat.position) === 0)

// The poll right after a step often lands inside a fade: it would keep the previous slide's state until the next poll (5 s). Ask again
// every 150 ms, at most 2.5 s, until the position is a slide again. Answers that fail or a session that ended end the wait.
async function settleAfterStep(show: Deck, first: any, session: number, serial: number) {
    let stat = first
    // Only the publish waits for the fade. What the navigation guard reads is recorded at once, as before: a Next pressed during the fade
    // must still see position 0 and be held, or PowerPoint swallows it.
    if (stat?.state === "viewing") recordRawPosition(stat)
    const deadline = Date.now() + 2500
    while (inTransition(stat) && Date.now() < deadline) {
        await sleep(150)
        // the budget is wall-clock time: no new stat once it has passed
        if (Date.now() >= deadline) return stat
        if (session !== generation || serial !== launchSerial) return stat
        try {
            stat = (await withTimeout(show.stat())) || {}
        } catch {
            return stat
        }
        if (session === generation && serial === launchSerial && stat?.state === "viewing") recordRawPosition(stat)
    }
    return stat
}

async function updateState(serial: number = launchSerial, afterStep = false) {
    // a poll that another launch began after is not this launch's any more: it does nothing
    if (serial !== launchSerial) return
    const show = currentSlideshow
    if (!show) return
    if (stateUpdater) clearTimeout(stateUpdater)
    const session = generation
    const id = openedPresentation

    let stat: any
    try {
        stat = (await withTimeout(show.stat())) || {}
    } catch (err) {
        if (currentSlideshow) console.info("STAT", err)
        if (session !== generation) return
        // a stat that timed out while a slide export was running is that export's delay, not a dead connector: ask again soon
        if (show.isExporting?.()) {
            schedulePoll(1000, serial)
            return
        }
        // while PowerPoint is on the projector the controller must work: reconnect first, and only treat the deck as ended when
        // the show cannot be confirmed (then FreeShow's output goes back on top)
        if (displayChanged && (await reconnectShow(show, session))) {
            if (session === generation) schedulePoll(0, serial)
            return
        }
        if (session !== generation) return
        // the show cannot be confirmed: this session is over for good, FreeShow goes back on top
        sessionState = "ended"
        void releaseProjector(serial)
        // keep polling: a show that is still there is stopped, never published as live again
        publish({})
        schedulePoll(5000, serial)
        return
    }
    if (afterStep && inTransition(stat)) stat = await settleAfterStep(show, stat, session, serial)
    if (session !== generation) return

    stat = normalizeStat(stat)

    if (stat?.state === "viewing") {
        if (sessionState === "ended") {
            // a show of an ended session is showing again (it came back after a reconnect, or Stop did not work): stop it, never publish it as live
            await stopStrayShow(show, session)
            return
        }
        if (sessionState === "booting") sessionState = "live"
    } else if (sessionState === "live") {
        sessionState = "ended"
        // PowerPoint left the show on its own: its pictures go right away
        stopSlideImages()
    }

    // the show is over (it ended or was left): FreeShow's outputs go back on top and PowerPoint's screen is restored
    if (stat?.state !== "viewing") void releaseProjector(serial)

    // slide pictures follow the slide that is showing
    if (stat?.state === "viewing" && !stat.ended) {
        startSlideImages(show, Number(stat.slides), Number(stat.position))
        slideImages?.setPosition(Number(stat.position))
    }

    // go live with the position first: titles and notes can fail (e.g. on Windows a quote in a note breaks the connector's JSON; on macOS the package drops curly quotes and emoji)
    lastState = { id, stat, info: lastInfo }
    publish({ ...lastState, images: currentImages(stat) })

    try {
        const info = normalizeInfo(await withTimeout(show.info()))
        if (session !== generation) return
        lastInfo = info
        lastState = { id, stat, info }
        publish({ ...lastState, images: currentImages(stat) })
    } catch (err) {
        if (currentSlideshow) console.info("INFO", err)
        if (session !== generation) return
    }

    // update state every once in a while in case presentation window is in focus
    schedulePoll(5000, serial)
}

// titles and notes are read by index, so they must always be arrays
export function normalizeInfo(info: any) {
    const data = info && typeof info === "object" ? info : {}
    // notes come with CR line breaks, titles can have a vertical tab (Shift+Enter): notes keep their lines, titles become one line
    const list = (value: unknown, clean: (text: string) => string) => (Array.isArray(value) ? value.map((text) => (typeof text === "string" ? clean(text) : "")) : typeof value === "string" ? [clean(value)] : [])
    return {
        ...data,
        titles: list(data.titles, (text) => text.replace(/[\r\n\v]+/g, " ").trim()),
        notes: list(data.notes, (text) => text.replace(/\r\n|\r|\v/g, "\n"))
    }
}

/**
 * App quit: end the connector so no PowerShell is left behind (on Windows it is killed after a short wait when it is stuck in COM).
 * Only our own managed copy is closed, within a short time; PowerPoint and the user's own presentations stay. Idempotent, and a no-op
 * when no deck was ever started. `immediate` (will-quit) skips the waits.
 */
export async function shutdownPresentation(immediate = false) {
    if (stateUpdater) clearTimeout(stateUpdater)
    generation++
    stopSlideImages()

    const show = currentSlideshow

    // 1. stop the show, then close our own copy: each step is sent with its own short timeout, so Close is always sent
    sessionState = "ended"
    if (show && !immediate) {
        await Promise.race([show.stop().catch(() => {}), sleep(1500)])
        if (loadedPath) await Promise.race([closeCopy(show, "powerpoint", loadedPath), sleep(1500)])
    }

    // 2. FreeShow's outputs go back on top and PowerPoint's slideshow screen is restored, while the connector still runs
    const released = releaseProjector()
    if (!immediate) await released

    // 3. end the connector
    currentSlideshow = null
    if (!show) return

    try {
        if (show.dispose) await show.dispose(immediate)
        else show.end()
    } catch (err) {
        console.info("Presentation shutdown", err)
    }
    if (!immediate) await cleanupDeckCopies()
}
