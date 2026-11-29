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
        dipToScreenRect: (rect) => screen.dipToScreenRect(null, rect),
        outputs: OutputHelper.getAllOutputs().map((output) => ({ id: output.id, window: output.window })),
        mainBounds: main && !main.isDestroyed() ? main.getBounds() : null
    }
}

/** The small file that keeps the user's own slideshow screen setting while a deck changes it (see displayRecovery.ts). */
export function getDisplayStatePath() {
    return path.join(app.getPath("userData"), "ppt-display.json")
}
