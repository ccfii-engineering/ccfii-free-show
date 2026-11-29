import os from "os"
import { getMainWindow } from "../.."
import { isKeynote, KEYNOTE_UNSUPPORTED } from "../../../common/presentation/keynote"
import { ToMain } from "../../../types/IPC/ToMain"
import { sendToMain } from "../../IPC/main"
import { closeDeck } from "./closeDeck"
import { cleanupDeckCopies, createDeckCopy } from "./deckCopy"
import { compareDeck, readDeckInfo } from "./deckInfo"
import { MacPowerPoint } from "./macPowerPoint"
import { WinPowerPoint } from "./winPowerPoint"
import { OutputHelper } from "../OutputHelper"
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
    /** app quit: ends the connector process (Windows) */
    dispose?(immediate?: boolean): Promise<void>
}

// copies left by an earlier session
void cleanupDeckCopies()

export function getPresentationApplications() {
    const list: string[] = (connectors as any)[os.platform()] || []
    return list
}

// tell the app there is no live deck, so controls and the Remote stop using old state
function sendClearedState() {
    generation++
    lastInfo = emptyInfo
    if (stateUpdater) clearTimeout(stateUpdater)
    publish({})
}

// every state carries the launch token of the app that started this deck, so the app can ignore states of other launches
let launchToken = ""
function publish(state: { id?: string; stat?: any; info?: any }) {
    sendToMain(ToMain.PRESENTATION_STATE, { ...state, token: launchToken } as any)
}

let alwaysOnTopDisabled: string[] = []
let starting = false
// a start or stop that arrives while a start is running is kept and run when it ends, never dropped
let pendingStart: { path: string; program: string; token?: string } | null = null
let stopQueued = false
export async function startSlideshow(data: { path: string; program: string; token?: string }) {
    if (closing || starting) {
        // kept and run when the current start or close ends
        pendingStart = data
        stopQueued = false
        return
    }
    launchToken = data.token || ""
    if (isKeynote(data.program, data.path)) {
        sendToMain(ToMain.ALERT, KEYNOTE_UNSUPPORTED)
        sendClearedState()
        return
    }
    starting = true
    stopQueued = false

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

    if (alwaysOnTopDisabled.length) return
    OutputHelper.getAllOutputs().forEach((output) => {
        if (output.window.isAlwaysOnTop()) {
            OutputValues.updateValue({ id: output.id, key: "alwaysOnTop", value: false })
            alwaysOnTopDisabled.push(output.id)
        }
    })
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

    function end() {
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

        setTimeout(() => {
            alwaysOnTopDisabled.forEach((id) => {
                OutputValues.updateValue({ id, key: "alwaysOnTop", value: true })
            })
            alwaysOnTopDisabled = []
        })
    }
}

let currentSlideshow: Deck | null = null
// the deck the app asked for (the id of the published state) and the managed copy that is loaded in the presentation app
let openedPresentation = ""
let loadedPath = ""
async function initPresentation(path: string, program = "powerpoint") {
    generation++
    lastInfo = emptyInfo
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
            currentSlideshow = new MacPowerPoint()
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
    if (stopQueued || pendingStart) {
        if (stopQueued) {
            stopQueued = false
            loadedPath = ""
            await closeCopy(currentSlideshow, program, copyPath)
            starting = false
            sendClearedState()
        }
        return
    }

    openedPresentation = path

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
let navigating = false
async function navigate(step: (show: Deck) => Promise<unknown>) {
    // set before the await so a second call during it is ignored
    if (navigating || navigationTimeout) return
    navigating = true

    try {
        await step(currentSlideshow!)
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

export async function presentationControl(data: { action: string }) {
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

    setTimeout(updateState)
}

let stateUpdater: NodeJS.Timeout | null = null
// a stalled poll must not block the next one or a stop
const pollTimeout = 4000
function withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject("presentation app did not answer"), pollTimeout)
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
// changes when a session starts or ends, so a poll that was already running cannot publish old state
let generation = 0
const emptyInfo = { titles: [] as string[], notes: [] as string[] }
let lastInfo: { titles: string[]; notes: string[] } = emptyInfo
async function updateState() {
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
        // the app does not answer: the deck is not live, but keep polling so the state returns when it does
        publish({})
        if (stateUpdater) clearTimeout(stateUpdater)
        stateUpdater = setTimeout(updateState, 5000)
        return
    }
    if (session !== generation) return

    // the end screen ("End of slide show, click to exit") reports a null position while still viewing
    if (stat?.state === "viewing" && stat.position === null) stat = { ...stat, ended: true }

    // go live with the position first: titles and notes can fail (e.g. on Windows a quote in a note breaks the connector's JSON; on macOS the package drops curly quotes and emoji)
    publish({ id, stat, info: lastInfo })

    try {
        const info = normalizeInfo(await withTimeout(show.info()))
        if (session !== generation) return
        lastInfo = info
        publish({ id, stat, info })
    } catch (err) {
        if (currentSlideshow) console.info("INFO", err)
        if (session !== generation) return
    }

    // update state every once in a while in case presentation window is in focus
    if (stateUpdater) clearTimeout(stateUpdater)
    stateUpdater = setTimeout(updateState, 5000)
}

// titles and notes are read by index, so they must always be arrays
export function normalizeInfo(info: any) {
    const data = info && typeof info === "object" ? info : {}
    const list = (value: unknown) => (Array.isArray(value) ? value.map((text) => (typeof text === "string" ? text : "")) : [])
    return { ...data, titles: list(data.titles), notes: list(data.notes) }
}

/**
 * App quit: end the connector so no PowerShell is left behind (on Windows it is killed after a short wait when it is stuck in COM).
 * Only our own managed copy is closed, within a short time; PowerPoint and the user's own presentations stay. Idempotent, and a no-op
 * when no deck was ever started. `immediate` (will-quit) skips the waits.
 */
export async function shutdownPresentation(immediate = false) {
    if (stateUpdater) clearTimeout(stateUpdater)
    generation++

    const show = currentSlideshow
    currentSlideshow = null
    if (!show) return

    try {
        if (show.dispose) await show.dispose(immediate)
        else {
            // macOS has no process of its own: close our copy without saving, but only for a moment
            if (!immediate && loadedPath) await Promise.race([closeDeck("powerpoint", loadedPath), new Promise((resolve) => setTimeout(resolve, 1500))])
            show.end()
        }
    } catch (err) {
        console.info("Presentation shutdown", err)
    }
    if (!immediate) await cleanupDeckCopies()
}
