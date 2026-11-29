import { describe, expect, it } from "vitest"
import { copyBaseName } from "../../../../common/presentation/copyName"
import { findSlideshowWindows, isSavedWindowAllowed, orderForChooser } from "./windowMatch"

const w = (name: string, id = name) => ({ id, name })
const find = (windows: { id: string; name: string }[], file: string) => findSlideshowWindows(windows, file, "PowerPoint")

describe("findSlideshowWindows", () => {
    it("auto-selects the slideshow window and not the editor window", () => {
        const windows = [w("deck.pptx - PowerPoint"), w("PowerPoint Slide Show - deck.pptx"), w("Notes")]
        expect(find(windows, "deck.pptx").match).toEqual([windows[1]])
    })

    it("never auto-selects a browser window that names the deck", () => {
        const windows = [w("Document viewer: deck.pptx - Chrome"), w("deck.pptx - PowerPoint")]
        const result = find(windows, "deck.pptx")
        expect(result.match).toEqual([])
        expect(result.choices).toEqual([windows[1]])
    })

    it("never auto-selects a browser window, even with a slideshow title", () => {
        for (const browser of ["Google Chrome", "Chrome", "Microsoft Edge", "Firefox", "Safari", "Brave", "Opera", "Vivaldi", "Arc"]) {
            const windows = [w(`PowerPoint Slide Show - deck.pptx - ${browser}`)]
            expect(find(windows, "deck.pptx").match).toEqual([])
        }
    })

    it("matches the deck name exactly", () => {
        const windows = [w("PowerPoint Slide Show - deck.final.pptx"), w("PowerPoint Slide Show - deck2.pptx"), w("PowerPoint Slide Show - deck.pptx", "right")]
        expect(find(windows, "deck.pptx").match).toEqual([windows[2]])
        expect(find([windows[0]], "deck.pptx").match).toEqual([])
        expect(find([windows[1]], "deck.pptx").match).toEqual([])
    })

    it("never auto-selects when the deck name is only part of a segment or a browser is named", () => {
        expect(find([w("PowerPoint Slide Show - new deck.pptx")], "deck.pptx").match).toEqual([])
        expect(find([w("PowerPoint Slide Show - deck.pptx - Chromium")], "deck.pptx").match).toEqual([])
        expect(find([w("PowerPoint Slide Show - deck.pptx \u2014 Mozilla Firefox")], "deck.pptx").match).toEqual([])
        expect(find([w("PowerPoint Slide Show \u2013 deck.pptx")], "deck.pptx").match).toHaveLength(1)
        expect(find([w("PowerPoint Slide Show \u2014 deck.pptx")], "deck.pptx").match).toHaveLength(1)
        expect(find([w("PowerPoint Slide Show - deck")], "deck.pptx").match).toHaveLength(1)
    })

    it("never auto-selects another deck's slideshow", () => {
        const windows = [w("PowerPoint Slide Show - deck2.pptx"), w("PowerPoint Slide Show - other.pptx")]
        const result = find(windows, "deck.pptx")
        expect(result.match).toEqual([])
    })

    it("handles spaces, dots and non-English characters in the file name", () => {
        const windows = [w("Sermon v1.2 Fiesta ñ - PowerPoint"), w("PowerPoint Slide Show - Sermon v1.2 Fiesta ñ.pptx")]
        expect(find(windows, "Sermon v1.2 Fiesta ñ.pptx").match).toEqual([windows[1]])
        const jp = [w("PowerPoint スライド ショー - 礼拝.pptx"), w("礼拝.pptx - PowerPoint")]
        expect(find(jp, "礼拝.pptx").match).toEqual([jp[0]])
    })

    it("matches decomposed and composed accents the same way", () => {
        const windows = [w("PowerPoint-Bildschirmpräsentation - Für Alle.pptx")]
        expect(find(windows, "Für Alle.pptx").match).toEqual(windows)
    })

    it("finds a localized slideshow title that does not contain the app name", () => {
        const windows = [w("Diaporama - deck.pptx"), w("deck.pptx - PowerPoint")]
        expect(find(windows, "deck.pptx").match).toEqual([windows[0]])
    })

    it("returns every candidate when several slideshow windows match", () => {
        const windows = [w("PowerPoint Slide Show - deck.pptx", "1"), w("PowerPoint Slide Show - deck.pptx", "2")]
        expect(find(windows, "deck.pptx").match).toHaveLength(2)
    })

    it("only offers the editor window while no slideshow window exists yet", () => {
        const windows = [w("deck.pptx - PowerPoint")]
        const result = find(windows, "deck.pptx")
        expect(result.match).toEqual([])
        expect(result.choices).toEqual(windows)
    })

    it("returns nothing when nothing matches", () => {
        expect(find([w("Browser")], "deck.pptx")).toEqual({ match: [], choices: [] })
    })

    it("does not read the deck name as a slideshow title", () => {
        const result = findSlideshowWindows([w("Diaporama.pptx - PowerPoint")], "Diaporama.pptx", "PowerPoint")
        expect(result.match).toEqual([])
        expect(result.choices).toHaveLength(1)
    })

    it("applies browser and editor rejections to a saved window title", () => {
        expect(isSavedWindowAllowed("PowerPoint Slide Show - deck.pptx", "deck.pptx", "PowerPoint")).toBe(true)
        expect(isSavedWindowAllowed("deck.pptx - PowerPoint", "deck.pptx", "PowerPoint")).toBe(false)
        // another deck's window, even a slideshow, is not this deck's saved window
        expect(isSavedWindowAllowed("other.pptx - PowerPoint", "deck.pptx", "PowerPoint")).toBe(false)
        expect(isSavedWindowAllowed("PowerPoint Slide Show - other.pptx", "deck.pptx", "PowerPoint")).toBe(false)
        expect(isSavedWindowAllowed("PowerPoint Slide Show - deck.pptx - Google Chrome", "deck.pptx", "PowerPoint")).toBe(false)
    })

    it("lists every window for the chooser, likely ones first", () => {
        const all = [w("Terminal"), w("PowerPoint Slide Show - deck.pptx"), w("Mail")]
        expect(orderForChooser(all, [all[1]]).map((a) => a.name)).toEqual(["PowerPoint Slide Show - deck.pptx", "Terminal", "Mail"])
    })

    it("accepts the managed copy's name", () => {
        const windows = [w("PowerPoint Slide Show - deck (FreeShow abc123).pptx"), w("PowerPoint Slide Show - other (FreeShow abc123).pptx")]
        expect(find(windows, "deck.pptx").match).toEqual([windows[0]])
    })

    it("matches the real macOS titles with brackets and no extension", () => {
        const windows = [w("PowerPoint Presenter View - [controller-test]"), w("controller-test"), w("PowerPoint Slide Show - [controller-test]")]
        const result = find(windows, "controller-test.pptx")
        expect(result.match).toEqual([windows[2]])
        // Presenter View after the slideshow, then the editor; the editor and Presenter View are never auto-selected
        expect(result.choices).toEqual([windows[2], windows[0], windows[1]])
    })

    it("keeps an en dash inside the deck name", () => {
        const windows = [w("Gratitude Changes v1.2 \u2013 Se\u00f1or"), w("PowerPoint Slide Show - [Gratitude Changes v1.2 \u2013 Se\u00f1or]"), w("PowerPoint Presenter View - [Gratitude Changes v1.2 \u2013 Se\u00f1or]")]
        const result = find(windows, "Gratitude Changes v1.2 \u2013 Se\u00f1or.pptx")
        expect(result.match).toEqual([windows[1]])
        expect(result.choices).toEqual([windows[1], windows[2], windows[0]])
    })

    it("matches the managed copy name inside brackets and the Windows form without brackets", () => {
        const copy = w("PowerPoint Slide Show - [controller-test (FreeShow abc123)]")
        const win = w("PowerPoint Slide Show - controller-test.pptx")
        expect(find([copy], "controller-test.pptx").match).toEqual([copy])
        expect(find([win], "controller-test.pptx").match).toEqual([win])
        expect(find([w("PowerPoint Slide Show - [other (FreeShow abc123)]")], "controller-test.pptx").match).toEqual([])
    })

    describe("real macOS captions (read-only mark as a dash segment)", () => {
        it("matches the managed copy with a double spaced Read-Only segment and no extension", () => {
            const win = w("PowerPoint Slide Show - [controller-test (FreeShow tstF1)  -  Read-Only]")
            const copy = copyBaseName("controller-test.pptx", "tstF1")
            expect(find([win], "controller-test.pptx").match).toEqual([win])
            expect(findSlideshowWindows([win], "controller-test.pptx", "PowerPoint", copy).match).toEqual([win])
            expect(isSavedWindowAllowed(win.name, "controller-test.pptx", "PowerPoint", copy)).toBe(true)
        })

        it("matches a single spaced mark, an en dash and a localized mark", () => {
            for (const mark of ["Read-Only", "Schreibgesch\u00fctzt", "Lecture seule", "Solo lectura"]) {
                for (const dash of ["-", "\u2013"]) {
                    const win = w(`PowerPoint Slide Show - [controller-test (FreeShow tstF1) ${dash} ${mark}]`)
                    expect(find([win], "controller-test.pptx").match).toEqual([win])
                }
            }
        })

        it("matches a decomposed (NFD) deck name with a dash in it", () => {
            const nfd = "Gratitude Changes v1.2 \u2013 Sen\u0303or".normalize("NFD")
            expect(nfd).not.toBe(nfd.normalize("NFC"))
            const win = w(`PowerPoint Slide Show - [${nfd} (FreeShow tstF1)  -  Read-Only]`)
            const file = "Gratitude Changes v1.2 \u2013 Se\u00f1or.pptx"
            expect(find([win], file).match).toEqual([win])
            expect(findSlideshowWindows([win], file, "PowerPoint", copyBaseName(file, "tstF1")).match).toEqual([win])
        })

        it("does not turn another deck's read-only copy into a match", () => {
            const other = w("PowerPoint Slide Show - [other (FreeShow tstF1)  -  Read-Only]")
            expect(find([other], "controller-test.pptx").match).toEqual([])
        })
    })

    describe("real Windows captions", () => {
        const dash = String.fromCharCode(0x2013)
        const senor = "Se" + String.fromCharCode(0xf1) + "or"
        const file = `Gratitude Changes v1.2 ${dash} ${senor}'s Deck.pptx`
        const copy = copyBaseName(file, "tok9")

        it("strips [Read-Only] and the trailing app name and matches the copy file name with its extension", () => {
            const slideshow = w(`PowerPoint Slide Show - [${copy}.pptx [Read-Only]] - PowerPoint`)
            const editor = w(`${copy}.pptx [Read-Only] - PowerPoint`)
            const result = findSlideshowWindows([editor, slideshow], file, "PowerPoint", copy)

            expect(result.match).toEqual([slideshow])
            expect(result.choices).toEqual([slideshow, editor])
        })

        it("also matches the original file name (no copy name given) and the name without an extension", () => {
            const original = w(`PowerPoint Slide Show - [${file} [Read-Only]] - PowerPoint`)
            const bare = w(`PowerPoint Slide Show - [${copy} [Read-Only]] - PowerPoint`)
            expect(findSlideshowWindows([original], file, "PowerPoint").match).toEqual([original])
            expect(findSlideshowWindows([bare], file, "PowerPoint", copy).match).toEqual([bare])
        })

        it("does not match another launch's copy or another deck", () => {
            const old = w(`PowerPoint Slide Show - [${copyBaseName(file, "old1")}.pptx [Read-Only]] - PowerPoint`)
            const other = w("PowerPoint Slide Show - [Other Deck.pptx [Read-Only]] - PowerPoint")
            expect(findSlideshowWindows([old, other], file, "PowerPoint", copy).match).toEqual([])
        })
    })

    describe("with this launch's copy name", () => {
        const copy = copyBaseName("deck.pptx", "now123")
        const forCopy = (windows: { id: string; name: string }[]) => findSlideshowWindows(windows, "deck.pptx", "PowerPoint", copy)

        it("picks the window of the current copy over an older slideshow of a deck with the same name", () => {
            const old = w("PowerPoint Slide Show - [deck (FreeShow old999)]")
            const oldPlain = w("PowerPoint Slide Show - [deck]")
            const current = w("PowerPoint Slide Show - [deck (FreeShow now123)]")
            const result = forCopy([old, oldPlain, current])

            expect(result.match).toEqual([current])
            // the older ones are still offered, after the current one
            expect(result.choices[0]).toEqual(current)
            expect(result.choices).toEqual(expect.arrayContaining([old, oldPlain]))
        })

        it("selects nothing and offers the choice list when only an older slideshow is open", () => {
            const old = w("PowerPoint Slide Show - [deck (FreeShow old999)]")
            const result = forCopy([old, w("PowerPoint Slide Show - deck.pptx")])

            expect(result.match).toEqual([])
            expect(result.choices).toHaveLength(2)
        })

        it("matches the Windows form with the extension", () => {
            const win = w("PowerPoint Slide Show - deck (FreeShow now123).pptx")
            expect(forCopy([win]).match).toEqual([win])
        })

        it("ignores a saved window of an older launch and uses one that names this copy", () => {
            expect(isSavedWindowAllowed("PowerPoint Slide Show - [deck (FreeShow old999)]", "deck.pptx", "PowerPoint", copy)).toBe(false)
            expect(isSavedWindowAllowed("PowerPoint Slide Show - [deck]", "deck.pptx", "PowerPoint", copy)).toBe(false)
            expect(isSavedWindowAllowed("PowerPoint Slide Show - [deck (FreeShow now123)]", "deck.pptx", "PowerPoint", copy)).toBe(true)
        })

        it("selects nothing when there is no launch", () => {
            const window = w("PowerPoint Slide Show - [deck (FreeShow now123)]")
            expect(findSlideshowWindows([window], "deck.pptx", "PowerPoint", "").match).toEqual([])
        })
    })
})
