import { describe, expect, it, vi } from "vitest"
import type { Resolution } from "../../../types/Settings"
import type { Clock } from "../../../types/Show"
import { validPreviewSize } from "../../common/util/internet"
import { previewColor, previewResolution } from "../../common/util/previewStyle"
import { chordOffset, chordTokens } from "./chordTokens"
import { stageAlign, stageBox, stageClock, stageImage, stageMediaStyle, stageNumber, stageStyle, stageText } from "./stagePresentation"

vi.mock("../../common/util/internet", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../common/util/internet")>()), internet: true }))

const overlay = "position:fixed;inset:0;z-index:2147483647"
const injected = `red;${overlay}`

describe("Internet Stage presentation values", () => {
    it("keeps text, whitespace and literal tags while converting virtual and empty lines", () => {
        expect(stageText("{cue}\n\nA[_VB]<br> B")).toBe("{cue}\n\nA\n<br> B")
        expect(stageText("")).toBe("\n")
    })

    it("bounds numeric fields and accepts only known alignment values", () => {
        expect(stageNumber(-45, 0, -100)).toBe(-45)
        for (const n of [NaN, Infinity, -1, 16385, "12", injected]) expect(stageNumber(n as number, 10)).toBe(10)
        expect(stageAlign("flex-start", "align-items")).toBe("flex-start")
        expect(stageAlign("right", "text-align")).toBe("right")
        expect(stageAlign(injected, "align-items")).toBe("center")
        expect(stageAlign("flex-start", "text-align")).toBe("center")
    })

    it("separates geometry, alignment and text before scaling", () => {
        const style = `left:-42px;width:1200px;height:900px;text-align:left;color:#abc;line-height:1.2;${overlay};font-size:90000px;background-image:url(/no);--foo:1`
        expect(stageStyle(style)).toBe("left:-42px;width:1200px;height:900px;text-align:left;color:#abc;line-height:1.2;")
        expect(stageStyle(style, "align")).toBe("text-align:left;")
        expect(stageStyle(style, "text")).toBe("text-align:left;color:#abc;line-height:1.2;")
        expect(stageStyle("width:-1px;height:auto;font-size:calc(3px);left:Infinity;")).toBe("")
    })

    it("scales design coordinates once and preserves relative dimensions", () => {
        const { boxStyle, bounds } = stageBox("top:80px;left:-20px;width:100%;height:invalid;position:fixed;", { width: 960, height: 270 })
        expect(boxStyle).toBe("top:80px;left:-20px;width:100%;")
        expect(bounds).toBe(";top:20px;left:-10px;")
    })

    it("accepts literal timer, warning, tracker and chord colors only", () => {
        expect(previewColor("#fc0")).toBe("#fc0")
        expect(previewColor("rgba(5, 80, 10, 0.7)")).toBe("rgba(5, 80, 10, 0.7)")
        for (const color of [injected, "url(/no)", "var(--accent)", "red!important", null]) expect(previewColor(color)).toBe("")
    })

    it("keeps clock formatting and excludes overrides of application props", () => {
        const clock = { type: "custom", dateFormat: "none", customFormat: "HH:mm", autoSize: injected, style: overlay, offsetDays: Infinity, seconds: false }
        expect(stageClock(clock as Clock)).toEqual({ type: "custom", dateFormat: "none", customFormat: "HH:mm", seconds: false, offsetDays: 0, showTime: true })
    })

    it("permits only bounded pixel dimensions for slide resolutions and JPEG frames", () => {
        const hd = { width: 1280, height: 720 }
        expect(validPreviewSize(hd)).toBe(true)
        expect(previewResolution(hd)).toEqual(hd)
        for (const width of [0, -3, 0.5, 16385, "1280", injected, Infinity, NaN]) {
            const size = { width, height: 720 } as Resolution
            expect(validPreviewSize(size)).toBe(false)
            expect(previewResolution(size)).toEqual({ width: 1920, height: 1080 })
        }
        expect(validPreviewSize(undefined)).toBe(false)
    })

    it("restricts thumbnails to raster data and reconstructs only fit and flips", () => {
        expect(stageImage("data:image/png;base64,QUJDRA==")).toBe(true)
        for (const path of ["/local", "https://example.invalid/", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/jpeg;foo;base64,AAAA"]) expect(stageImage(path)).toBe(false)
        expect(stageMediaStyle({ fit: injected, flipped: true, filter: injected, blend: injected })).toBe("object-fit: contain;transform: scale(-1, 1);")
        expect(stageMediaStyle({ fit: "cover", flippedY: true })).toBe("object-fit: cover;transform: scale(1, -1);")
    })

    it("keeps ordered negative, inline and trailing chords separate from lyric text", () => {
        const keys = ["<b>end</b>", "C", "<i>before</i>", "<a>first</a>", "D"]
        const chords = [30, 1, -2, -1, 12].map((pos, i) => ({ pos, key: keys[i], id: String(i) }))
        expect(chordTokens({ align: "", text: [{ value: "<&", style: "" }], chords })).toEqual([
            { kind: "chord", value: keys[3], offset: -1 },
            { kind: "chord", value: keys[2], offset: -2 },
            { kind: "invisible", value: "<" },
            { kind: "chord", value: "C" },
            { kind: "invisible", value: "&" },
            { kind: "chord", value: "D", offset: 1 },
            { kind: "chord", value: keys[0], offset: 2 }
        ])
        expect(chordOffset(-2, 0.5)).toBe("transform: translateX(calc(-100% - 60px));")
        expect(chordOffset(1, 0.5)).toBe("transform: translateX(30px);")
        expect(chordOffset()).toBe("")
    })
})
