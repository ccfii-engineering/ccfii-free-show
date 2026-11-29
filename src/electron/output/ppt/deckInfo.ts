import { XMLParser } from "fast-xml-parser"
import fs from "fs"
import path from "path"
import yauzl from "yauzl"
import { POWERPOINT_ARCHIVE_LIMITS } from "../../data/powerpointArchivePreflight"

// Slide count and slide titles (in presentation order) of an Open XML deck, used to check that the presentation app
// really plays the deck FreeShow opened. ppt, pps, pot, odp and key are not read: there is no cheap way to get their
// slide count (binary or different packages), so those decks are not verified.

export interface DeckInfo {
    slides: number
    titles: string[]
}

const zipFamily = ["pptx", "pptm", "ppsx", "ppsm", "potx", "potm"]
const maxPartBytes = 4 * 1024 * 1024
const titleTypes = ["title", "ctrTitle"]

export function canReadDeck(filePath: string) {
    return zipFamily.includes(path.extname(filePath).slice(1).toLowerCase())
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", removeNSPrefix: true, trimValues: false })
const asArray = (value: any) => (Array.isArray(value) ? value : value === undefined ? [] : [value])

// <a:t> is a string, or an object with "#text" when it has attributes (xml:space)
function textOf(node: any): string {
    if (node === null || node === undefined) return ""
    if (typeof node === "object") return textOf(node["#text"])
    return String(node)
}

function slideTitle(xml: string) {
    const root = parser.parse(xml)
    let title = ""
    const walk = (node: any) => {
        if (title || !node || typeof node !== "object") return
        if (Array.isArray(node)) return node.forEach(walk)
        if (node.nvSpPr?.nvPr?.ph && titleTypes.includes(node.nvSpPr.nvPr.ph["@_type"]) && node.txBody) {
            title = asArray(node.txBody.p)
                .map((p: any) =>
                    asArray(p.r)
                        .map((r: any) => textOf(r.t))
                        .join("")
                )
                .join(" ")
            return
        }
        Object.values(node).forEach(walk)
    }
    walk(root)
    return normalizeTitle(title)
}

// all whitespace and control characters are dropped: a Shift+Enter in a title is a line break in the file and a vertical tab or space
// in PowerPoint's text, so "Sunday<br/>Service" and "Sunday Service" must be the same title
export function normalizeTitle(text: string) {
    return String(text || "")
        .normalize("NFC")
        .replace(/[\s\p{C}]+/gu, "")
        .toLowerCase()
}

function readParts(filePath: string, wanted: (name: string) => boolean): Promise<Map<string, string>> {
    return new Promise((resolve, reject) => {
        yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (error, zip) => {
            if (error || !zip) return reject(error || new Error("Could not open the archive"))

            const entries: yauzl.Entry[] = []
            let count = 0
            zip.on("entry", (entry: yauzl.Entry) => {
                if (++count > POWERPOINT_ARCHIVE_LIMITS.maxEntries) {
                    zip.close()
                    return reject(new Error("Too many entries"))
                }
                if (wanted(entry.fileName)) {
                    if (entry.uncompressedSize > maxPartBytes) {
                        zip.close()
                        return reject(new Error("A slide part is too large"))
                    }
                    entries.push(entry)
                }
                zip.readEntry()
            })
            zip.on("error", reject)
            zip.on("end", async () => {
                try {
                    const parts = new Map<string, string>()
                    for (const entry of entries) {
                        const text = await new Promise<string>((done, fail) => {
                            zip.openReadStream(entry, (err, stream) => {
                                if (err || !stream) return fail(err || new Error("Could not read"))
                                const chunks: Buffer[] = []
                                stream.on("data", (chunk) => chunks.push(chunk))
                                stream.on("error", fail)
                                stream.on("end", () => done(Buffer.concat(chunks).toString("utf8")))
                            })
                        })
                        parts.set(entry.fileName, text)
                    }
                    resolve(parts)
                } catch (err) {
                    reject(err)
                } finally {
                    zip.close()
                }
            })
            zip.readEntry()
        })
    })
}

/** null when the format is not read, or the file cannot be read within the limits (then the deck is not verified) */
export async function readDeckInfo(filePath: string): Promise<DeckInfo | null> {
    if (!canReadDeck(filePath)) return null

    try {
        const stat = await fs.promises.stat(filePath)
        if (!stat.isFile() || stat.size > POWERPOINT_ARCHIVE_LIMITS.maxSourceBytes) return null

        const parts = await readParts(filePath, (name) => name === "ppt/presentation.xml" || name === "ppt/_rels/presentation.xml.rels" || /^ppt\/slides\/[^/]+\.xml$/.test(name))
        const rels = parser.parse(parts.get("ppt/_rels/presentation.xml.rels") || "")

        const targets = new Map<string, string>()
        asArray(rels?.Relationships?.Relationship).forEach((rel: any) => targets.set(rel["@_Id"], String(rel["@_Target"] || "")))

        const list = readSlideOrder(parts.get("ppt/presentation.xml") || "")
        if (!list.length || list.length > POWERPOINT_ARCHIVE_LIMITS.maxSlides) return null

        const titles = list.map((relId) => {
            const target = targets.get(relId)
            if (!target) return ""
            const name = target.startsWith("/") ? target.slice(1) : path.posix.normalize(path.posix.join("ppt", target))
            const xml = parts.get(name)
            return xml ? slideTitle(xml) : ""
        })
        return { slides: list.length, titles }
    } catch (error) {
        console.info("Could not read the deck to verify it:", error)
        return null
    }
}

// relationship ids of the slides in presentation order (the namespace prefix of r:id is kept here)
function readSlideOrder(xml: string): string[] {
    const ids: string[] = []
    const matcher = /<(?:\w+:)?sldId\b[^>]*?\br:id="([^"]+)"/g
    let match: RegExpExecArray | null
    while ((match = matcher.exec(xml))) ids.push(match[1])
    return ids
}

export interface DeckCheck {
    ok: boolean
    reason?: string
}

/**
 * The running deck must have the same slide count. Titles are only a tie-breaker: the deck fails when MOST of the titles that both
 * sides have disagree. Empty titles do not count, and a deck without comparable titles passes on the count alone.
 */
export function compareDeck(expected: DeckInfo, running: { slides?: number; titles?: unknown }): DeckCheck {
    if (Number(running.slides) !== expected.slides) return { ok: false, reason: `slide count ${running.slides} instead of ${expected.slides}` }

    const runningTitles = Array.isArray(running.titles) ? running.titles.map((title) => normalizeTitle(String(title ?? ""))) : []
    let compared = 0
    let different = 0
    expected.titles.forEach((title, index) => {
        const other = runningTitles[index]
        if (!title || !other) return
        compared++
        if (title !== other) different++
    })
    if (compared > 0 && different > compared / 2) return { ok: false, reason: "slide titles differ" }
    return { ok: true }
}
