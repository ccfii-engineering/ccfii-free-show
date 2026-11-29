import { describe, expect, it } from "vitest"
import { findSlideshowWindows } from "./windowMatch"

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
})
