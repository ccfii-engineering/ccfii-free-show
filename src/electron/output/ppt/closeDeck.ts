import { execFile } from "child_process"
import path from "path"

// FreeShow must never write to the user's deck, so it does not use the slideshow package's close(): the macOS connector
// closes with `saving: yes`, which would save annotations or any change made during the show into the original file.
// The path is an AppleScript `argv` item, never part of the script text and never in a shell string.

const powerpointScript = `on run argv
    set targetPath to item 1 of argv
    set hfsPath to ""
    try
        set hfsPath to (POSIX file targetPath) as text
    end try
    if application "Microsoft PowerPoint" is running then
        tell application "Microsoft PowerPoint"
            repeat with i from (count of presentations) to 1 by -1
                set p to presentation i
                set n to full name of p
                if n is targetPath or n is hfsPath then close p saving no
            end repeat
        end tell
    end if
end run`

const keynoteScript = `on run argv
    set targetPath to item 1 of argv
    if application "Keynote" is running then
        tell application "Keynote"
            repeat with i from (count of documents) to 1 by -1
                set d to document i
                try
                    if (POSIX path of (file of d as alias)) is targetPath then close d saving no
                end try
            end repeat
        end tell
    end if
end run`

type Exec = typeof execFile

/**
 * Close only the deck FreeShow opened, without saving. macOS only.
 * Windows is skipped on purpose: the package's close() cannot be made save-safe without patching it, and `powerpnt.exe /C file`
 * opens the next deck next to the old one, so nothing needs closing.
 */
export function closeDeck(program: string, deckPath: string, platform: string = process.platform, run: Exec = execFile): Promise<void> {
    if (platform !== "darwin" || !deckPath || !path.isAbsolute(deckPath)) return Promise.resolve()

    const script = program.startsWith("keynote") ? keynoteScript : powerpointScript
    return new Promise((resolve, reject) => {
        // execFile starts the program directly, there is no shell
        run("osascript", ["-e", script, deckPath], (error) => (error ? reject(error) : resolve()))
    })
}
