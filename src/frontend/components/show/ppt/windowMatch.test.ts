import { describe, expect, it } from "vitest"
import { findSlideshowWindows } from "./windowMatch"

const w = (name: string, id = name) => ({ id, name })

describe("findSlideshowWindows", () => {
    it("finds the slideshow window and skips the editor window", () => {
        const windows = [w("deck.pptx - PowerPoint"), w("PowerPoint Slide Show - deck.pptx"), w("Notes")]
        expect(findSlideshowWindows(windows, "deck.pptx", "PowerPoint")).toEqual([windows[1]])
    })

    it("handles spaces, dots and non-English characters in the file name", () => {
        const windows = [w("Sermon v1.2 Fiesta ñ - PowerPoint"), w("PowerPoint Slide Show - Sermon v1.2 Fiesta ñ.pptx")]
        expect(findSlideshowWindows(windows, "Sermon v1.2 Fiesta ñ.pptx", "PowerPoint")).toEqual([windows[1]])
        const jp = [w("PowerPoint スライド ショー - 礼拝.pptx"), w("礼拝.pptx - PowerPoint")]
        expect(findSlideshowWindows(jp, "礼拝.pptx", "PowerPoint")).toEqual([jp[0]])
    })

    it("matches decomposed and composed accents the same way", () => {
        const windows = [w("PowerPoint-Bildschirmpräsentation - Für Alle.pptx")]
        expect(findSlideshowWindows(windows, "Für Alle.pptx", "PowerPoint")).toEqual(windows)
    })

    it("finds a localized title that does not contain the app name", () => {
        const windows = [w("Diaporama - deck.pptx"), w("deck.pptx - PowerPoint")]
        expect(findSlideshowWindows(windows, "deck.pptx", "PowerPoint")).toEqual([windows[0]])
    })

    it("returns every candidate when several slideshow windows match", () => {
        const windows = [w("PowerPoint Slide Show - deck.pptx", "1"), w("PowerPoint Slide Show - deck.pptx", "2")]
        expect(findSlideshowWindows(windows, "deck.pptx", "PowerPoint")).toHaveLength(2)
    })

    it("falls back to the editor window when no slideshow window exists yet", () => {
        const windows = [w("deck.pptx - PowerPoint")]
        expect(findSlideshowWindows(windows, "deck.pptx", "PowerPoint")).toEqual(windows)
    })

    it("returns nothing when nothing matches", () => {
        expect(findSlideshowWindows([w("Browser")], "deck.pptx", "PowerPoint")).toEqual([])
    })
})
