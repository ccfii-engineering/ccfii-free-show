import fs from "fs"
import os from "os"
import path from "path"
import { safeCopyToken } from "../../../common/presentation/copyName"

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
    const safeToken = safeCopyToken(token) || Date.now().toString(36)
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

const imagesName = /^images-[A-Za-z0-9_-]+$/

/** The folder for the slide pictures of one launch, inside our own folder: `freeshow-ppt/images-<token>`. */
export function getSlideImageFolder(token: string, root: string = os.tmpdir()) {
    return path.join(getDeckCopyFolder(root), "images-" + (safeCopyToken(token) || "x"))
}

// picture writes that are running: a cleanup waits for them, so a write and a cleanup never run against each other
const imageWrites = new Set<Promise<unknown>>()

/**
 * Write one slide picture. `isActive` says whether the session that rendered it still lives (Stop, Clear and a new launch end it before
 * their cleanup starts). The PNG goes to a temporary name and is renamed into place only when the session is still active and the folder
 * still exists: a picture that finishes after Clear is discarded and a cleaned-up folder is never created again. false = discarded.
 */
export function writeSlideImage(file: string, png: Buffer, isActive: () => boolean): Promise<boolean> {
    if (!isActive()) return Promise.resolve(false)
    const dir = path.dirname(file)
    const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
    const write = (async () => {
        try {
            await fs.promises.mkdir(dir, { recursive: true })
            await fs.promises.writeFile(temp, png)
            if (!isActive()) return false
            await fs.promises.rename(temp, file)
            return true
        } catch (err) {
            // the folder is gone (cleaned up meanwhile): nothing to keep
            if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return false
            throw err
        } finally {
            // after a rename the temporary name no longer exists
            await fs.promises.unlink(temp).catch(() => {})
        }
    })()
    imageWrites.add(write)
    const forget = () => imageWrites.delete(write)
    write.then(forget, forget)
    return write
}

/** Delete the picture folders except the one of `keepToken`. Only real folders with our name directly in our folder are touched. */
export async function cleanupSlideImages(keepToken: string = "", root: string = os.tmpdir()) {
    // a picture that is being written finishes (and discards itself, its session is over) before the folder goes
    await Promise.allSettled([...imageWrites])
    const folder = getDeckCopyFolder(root)
    let names: string[] = []
    try {
        names = await fs.promises.readdir(folder)
    } catch {
        return
    }

    const keep = keepToken ? "images-" + safeCopyToken(keepToken) : ""
    for (const name of names) {
        if (!imagesName.test(name) || name === keep) continue

        const dir = path.join(folder, name)
        try {
            const stat = await fs.promises.lstat(dir)
            if (stat.isDirectory() && !stat.isSymbolicLink()) await fs.promises.rm(dir, { recursive: true, force: true })
        } catch {
            // in use or gone: the next cleanup retries
        }
    }
}
