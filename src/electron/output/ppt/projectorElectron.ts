import { app, screen } from "electron"
import path from "path"
import { getMainWindow } from "../.."
import { OutputHelper } from "../OutputHelper"
import type { ProjectorDeps } from "./projector"

/** The real displays and output windows, for projector.ts. */
export function getProjectorDeps(): ProjectorDeps {
    const main = getMainWindow()
    return {
        getDisplayMatching: (rect) => screen.getDisplayMatching(rect),
        // macOS (the AppleScript window positions are points, like Electron's bounds, both with the origin at the top left of the primary
        // display) and Linux have no DIP to pixel conversion; only Windows converts
        dipToScreenRect: (rect) => (process.platform === "win32" ? screen.dipToScreenRect(null, rect) : rect),
        displayCount: process.platform === "darwin" ? screen.getAllDisplays().length : undefined,
        outputs: OutputHelper.getAllOutputs().map((output) => ({ id: output.id, window: output.window })),
        mainBounds: main && !main.isDestroyed() ? main.getBounds() : null
    }
}

/** The small file that keeps the user's own slideshow screen setting while a deck changes it (see displayRecovery.ts). */
export function getDisplayStatePath() {
    return path.join(app.getPath("userData"), "ppt-display.json")
}
