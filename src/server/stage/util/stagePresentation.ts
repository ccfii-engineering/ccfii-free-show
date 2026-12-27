import type { Resolution } from "../../../types/Settings"
import type { Clock } from "../../../types/Show"
import { internet } from "../../common/util/internet"
import { previewFit, previewStyle } from "../../common/util/previewStyle"
import { VIRTUAL_BREAK_CHAR } from "../../common/util/show"
import { getStyles } from "../../common/util/style"

// Keep the original text, including literal <br> tags. Only FreeShow's own
// virtual break marker represents a newline in a plain-text Stage preview.
export function stageText(value: string) {
    return typeof value === "string" && value ? value.replaceAll(VIRTUAL_BREAK_CHAR, "\n") : "\n"
}

export function stageNumber(value: number, fallback = 0, min = 0, max = 16384) {
    if (!internet) return value
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback
}

const alignment = {
    "align-items": ["start", "center", "end", "flex-start", "flex-end", "baseline", "stretch"],
    "justify-content": ["start", "center", "end", "flex-start", "flex-end", "space-between", "space-around", "space-evenly"],
    "text-align": ["start", "center", "end", "left", "right", "justify"]
}

export function stageAlign(value: string, key: keyof typeof alignment) {
    return !internet || alignment[key].includes(value) ? value : "center"
}

// Filter the authored declarations before parsing or scaling, keeping geometry
// on the box itself and alignment declarations on the alignment containers.
export function stageStyle(style: string | undefined, scope: "box" | "align" | "text" = "box") {
    if (!internet) return style || ""
    let result = ""
    for (const declaration of (previewStyle(style) || "").split(";")) {
        const [key, value] = declaration.split(":")
        if (!value) continue
        if (Object.hasOwn(alignment, key)) {
            if (stageAlign(value, key as keyof typeof alignment) !== value) continue
        } else if (scope === "align") continue
        else if (["top", "left", "width", "height", "gap", "border-radius", "font-size", "line-height"].includes(key)) {
            if (scope === "text" && !["font-size", "line-height"].includes(key)) continue
            const n = Number(value.replace(/(px|%)$/, ""))
            const position = key === "top" || key === "left"
            const max = key === "font-size" ? 800 : 16384
            if (!Number.isFinite(n) || n < (position ? -max : 0) || n > max) continue
        }
        result += `${key}:${value};`
    }
    return result
}

// Stage works in 1920 × 1080 design coordinates. Relative dimensions already
// scale with their container and should not be interpreted as pixel counts.
export function stageBox(style: string, resolution: Resolution) {
    const boxStyle = stageStyle(style)
    const values = getStyles(boxStyle, true)
    const units = internet ? getStyles(boxStyle) : undefined
    let bounds = ";"
    for (const key of ["top", "left", "width", "height"]) {
        const value = Number(values[key])
        if (internet && (!Number.isFinite(value) || units?.[key]?.endsWith("%"))) continue
        const ratio = key === "top" || key === "height" ? resolution.height / 1080 : resolution.width / 1920
        bounds += `${key}:${value * ratio}px;`
    }
    return { boxStyle, values, bounds }
}

// Clock props are spread by both layout and slide items. Do not let arbitrary
// fields override application-owned props such as style or autoSize.
export function stageClock(clock?: Clock): Clock | undefined {
    if (!internet || !clock) return clock
    const { type, dateFormat, customFormat, offsetDays, showTime, seconds } = clock
    return {
        type: type === "analog" || type === "custom" ? type : "digital",
        dateFormat: typeof dateFormat === "string" ? dateFormat : "none",
        customFormat: typeof customFormat === "string" ? customFormat : undefined,
        offsetDays: stageNumber(offsetDays ?? 0, 0, -36500, 36500),
        showTime: showTime !== false,
        seconds: seconds !== false
    }
}

export function stageImage(path: string) {
    return !internet || (typeof path === "string" && /^data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/]+=*$/i.test(path))
}

export function stageMediaStyle(mediaStyle: any) {
    const flip = `transform: scale(${mediaStyle?.flipped ? "-1" : "1"}, ${mediaStyle?.flippedY ? "-1" : "1"});`
    const fit = `object-fit: ${previewFit(mediaStyle?.fit || "contain")};`
    return internet ? fit + flip : fit + `filter: ${mediaStyle.filter || ""};` + flip + `mix-blend-mode: ${mediaStyle.blend || "normal"};`
}
