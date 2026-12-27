import type { Resolution } from "../../../types/Settings"
import { internet, validPreviewSize } from "./internet"

// Invitation previews may describe a slide, but cannot supply arbitrary CSS to
// the operator's page. Rebuild declarations from literal values only.
const previewProperties = new Set(["left", "top", "width", "height", "color", "background-color", "font-size", "font-weight", "font-style", "text-align", "text-decoration", "align-items", "justify-content", "line-height", "gap", "border-radius"])
const literalColor = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d.,% /]+\))$/i

export function previewStyle(style: string | undefined) {
    if (!internet) return style
    if (typeof style !== "string") return ""
    const declarations: string[] = []
    for (const declaration of style.split(";")) {
        const [key, value] = declaration.split(":").map((part) => part.trim())
        if (!previewProperties.has(key) || !value) continue
        if (literalColor.test(value) || /^-?\d+(?:\.\d+)?(?:px|%)?$|^[a-z-]+$/i.test(value)) declarations.push(`${key}:${value};`)
    }
    return declarations.join("")
}

export function previewColor(color: string | null) {
    return !internet || (typeof color === "string" && literalColor.test(color)) ? color : ""
}

export function previewFit(fit: string) {
    return !internet || ["contain", "cover", "fill", "none", "scale-down"].includes(fit) ? fit : "contain"
}

export function previewResolution(resolution: Resolution) {
    if (internet && !validPreviewSize(resolution)) return { width: 1920, height: 1080 }
    return resolution
}
