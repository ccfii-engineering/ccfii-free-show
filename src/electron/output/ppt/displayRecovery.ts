import fs from "fs"
import path from "path"

// PowerPoint's slideshow monitor (a registry value) is changed while a deck runs. The user's own value is kept in a small file so a
// crash can put it back on the next app start. Saved once per app session, when the first launch changes it.

export interface DisplayState {
    original: string | null
}

export async function saveDisplayState(file: string, state: DisplayState) {
    try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true })
        await fs.promises.writeFile(file, JSON.stringify(state), "utf8")
    } catch (err) {
        console.info("Could not save the slideshow screen setting", err)
    }
}

export async function clearDisplayState(file: string) {
    await fs.promises.rm(file, { force: true }).catch(() => {})
}

export async function readDisplayState(file: string): Promise<DisplayState | null> {
    try {
        const data = JSON.parse(await fs.promises.readFile(file, "utf8"))
        return { original: typeof data?.original === "string" && data.original ? data.original : null }
    } catch {
        return null
    }
}

/** App start: a file left behind means the last session ended with PowerPoint's screen changed (a crash): restore it. The file goes only after a successful restore. */
export async function recoverDisplay(file: string, restore: (original: string | null) => Promise<unknown>) {
    const state = await readDisplayState(file)
    if (!state) return false

    try {
        await restore(state.original)
    } catch (err) {
        // the file stays, the next app start tries again
        console.info("Could not restore the slideshow screen", err)
        return false
    }
    await clearDisplayState(file)
    return true
}
