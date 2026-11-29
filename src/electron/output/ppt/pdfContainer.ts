import fs from "fs"
import os from "os"
import path from "path"

const containerFolderName = "freeshow-ppt"

/** `~/Library/Containers/com.microsoft.Powerpoint/Data/tmp/freeshow-ppt`: our own folder in PowerPoint's sandbox. */
export function getPdfContainerRoot(home: string = os.homedir()) {
    return path.join(home, "Library", "Containers", "com.microsoft.Powerpoint", "Data", "tmp", containerFolderName)
}

/** Remove our own folder in PowerPoint's container (only that folder, never anything else there). */
export async function cleanupPdfContainer(home: string = os.homedir()) {
    try {
        await fs.promises.rm(getPdfContainerRoot(home), { recursive: true, force: true })
    } catch {
        // protected or gone: the next cleanup retries
    }
}
