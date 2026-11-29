import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { writePptxFixture } from "../../../../scripts/tests/helpers/pptxFixture"
import { canReadDeck, compareDeck, readDeckInfo } from "./deckInfo"

vi.mock("../../data/powerpointArchivePreflight", () => ({ POWERPOINT_ARCHIVE_LIMITS: { maxSourceBytes: 100 * 1024 * 1024, maxEntries: 10000, maxSlides: 500 } }))

const ns = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`
const slide = (title: string) => `<p:sld ${ns}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`

describe("deck info", () => {
    let root = ""
    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "freeshow-deckinfo-test-"))
    })
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

    it("reads the slide count and titles in presentation order", async () => {
        const file = path.join(root, "two.pptx")
        // slide2 comes first in the presentation
        await writePptxFixture(file, {
            "ppt/presentation.xml": `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst></p:presentation>`,
            "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="x" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="x" Target="slides/slide1.xml"/></Relationships>`,
            "ppt/slides/slide1.xml": slide("Second  Title"),
            "ppt/slides/slide2.xml": slide("First Title")
        })

        expect(await readDeckInfo(file)).toEqual({ slides: 2, titles: ["firsttitle", "secondtitle"] })
    })

    it("does not read formats it cannot parse and returns null for a broken file", async () => {
        expect(canReadDeck("a.key")).toBe(false)
        expect(canReadDeck("a.ppt")).toBe(false)
        expect(canReadDeck("a.PPSX")).toBe(true)
        expect(await readDeckInfo("/nope/a.pps")).toBeNull()

        const broken = path.join(root, "broken.pptx")
        fs.writeFileSync(broken, "not a zip")
        expect(await readDeckInfo(broken)).toBeNull()
    })
})

describe("titles", () => {
    let root = ""
    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "freeshow-decktitle-test-"))
    })
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

    it("joins runs and line breaks (Shift+Enter) and compares without whitespace", async () => {
        const file = path.join(root, "br.pptx")
        const title = `<p:sld ${ns}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Sunday</a:t></a:r><a:br/><a:r><a:t>Service</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
        await writePptxFixture(file, { "ppt/slides/slide1.xml": title })

        const info = await readDeckInfo(file)
        expect(info?.titles).toEqual(["sundayservice"])
        expect(compareDeck(info!, { slides: 1, titles: ["Sunday Service"] }).ok).toBe(true)
        expect(compareDeck(info!, { slides: 1, titles: ["Sunday\u000bService"] }).ok).toBe(true)
    })

    it("finds a title inside a group shape", async () => {
        const file = path.join(root, "group.pptx")
        const inner = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="T"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Grouped Title</a:t></a:r></a:p></p:txBody></p:sp>`
        await writePptxFixture(file, { "ppt/slides/slide1.xml": `<p:sld ${ns}><p:cSld><p:spTree><p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:grpSp></p:spTree></p:cSld></p:sld>` })

        expect((await readDeckInfo(file))?.titles).toEqual(["groupedtitle"])
    })
})

describe("compareDeck", () => {
    const expected = { slides: 3, titles: ["intro", "", "end"] }

    it("passes for the same slide count and matching titles", () => {
        expect(compareDeck(expected, { slides: 3, titles: ["Intro", "x", " END "] }).ok).toBe(true)
    })

    it("fails for another slide count", () => {
        expect(compareDeck(expected, { slides: 5, titles: ["intro", "", "end"] }).ok).toBe(false)
    })

    it("fails when most comparable titles differ and passes without comparable titles", () => {
        expect(compareDeck(expected, { slides: 3, titles: ["other", "x", "else"] }).ok).toBe(false)
        expect(compareDeck(expected, { slides: 3, titles: [] }).ok).toBe(true)
        expect(compareDeck(expected, { slides: 3 }).ok).toBe(true)
        // empty titles on either side do not count
        expect(compareDeck({ slides: 2, titles: ["", ""] }, { slides: 2, titles: ["a", "b"] }).ok).toBe(true)
        expect(compareDeck({ slides: 2, titles: ["a", "b"] }, { slides: 2, titles: ["", ""] }).ok).toBe(true)
    })

    it("keeps the slide count as the first rule and allows a minority of different titles", () => {
        expect(compareDeck({ slides: 3, titles: ["a", "b", "c"] }, { slides: 4, titles: ["a", "b", "c"] }).ok).toBe(false)
        expect(compareDeck({ slides: 3, titles: ["a", "b", "c"] }, { slides: 3, titles: ["a", "b", "zzz"] }).ok).toBe(true)
        expect(compareDeck({ slides: 2, titles: ["a", "b"] }, { slides: 2, titles: ["x", "b"] }).ok).toBe(true)
    })
})
