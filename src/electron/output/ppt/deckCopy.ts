import fs from "fs"
import os from "os"
import path from "path"

// FreeShow plays a managed copy of the deck, never the original: PowerPoint (AutoSave) and the slideshow connector (START changes
// the slideshow settings) can write to the file they open. The copy keeps the original base name so window titles still contain it.

const folderName = "freeshow-ppt"
const copyName = / \(FreeShow [A-Za-z0-9_-]+\)\.[A-Za-z0-9]+$/

export function getDeckCopyFolder(root: string = os.tmpdir()) {
    return path.join(root, folderName)
}

/** `<original base name> (FreeShow <token>).<ext>` (round brackets: macOS titles put the name in square brackets) inside our own folder, read-only when the OS allows it */
export async function createDeckCopy(originalPath: string, token: string, root: string = os.tmpdir()): Promise<string> {
    const folder = getDeckCopyFolder(root)
    await fs.promises.mkdir(folder, { recursive: true })

    const extension = path.extname(originalPath)
    const base = path.basename(originalPath, extension)
    const safeToken =
        String(token || "")
            .replace(/[^A-Za-z0-9_-]/g, "")
            .slice(0, 24) || Date.now().toString(36)
    const copyPath = path.join(folder, `${base} (FreeShow ${safeToken})${extension}`)

    // never overwrite: a unique name per launch
    await fs.promises.copyFile(originalPath, copyPath, fs.constants.COPYFILE_EXCL)
    try {
        await fs.promises.chmod(copyPath, 0o444)
    } catch {
        // read-only is best effort
    }
    return copyPath
}

/** Delete our copies except `keepPath`. Only plain files that sit directly in our folder and have our name pattern are touched. */
export async function cleanupDeckCopies(keepPath: string = "", root: string = os.tmpdir()) {
    const folder = getDeckCopyFolder(root)
    let names: string[] = []
    try {
        names = await fs.promises.readdir(folder)
    } catch {
        return
    }

    const keep = keepPath ? path.resolve(keepPath) : ""
    for (const name of names) {
        if (!copyName.test(name)) continue

        const filePath = path.join(folder, name)
        if (path.dirname(path.resolve(filePath)) !== path.resolve(folder) || path.resolve(filePath) === keep) continue

        try {
            // lstat: a link is never followed or removed through its target
            const stat = await fs.promises.lstat(filePath)
            if (!stat.isFile()) continue
            await fs.promises.chmod(filePath, 0o666).catch(() => {})
            await fs.promises.unlink(filePath)
        } catch {
            // in use by the presentation app (Windows) or already gone: the next cleanup retries
        }
    }
}
