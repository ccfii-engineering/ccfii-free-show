// electron/data/media.ts
export const videoExtensions = ["mp4", "webm", "ogv", "mov", "m4v", "3gp", "3g2", "avi", "mkv", "flv", "mpeg", "mpg", "wmv"]
export const imageExtensions = ["jpg", "jpeg", "png", "gif", "bmp", "svg", "webp", "tiff", "tif", "jfif", "avif", "heic"]
export const audioExtensions = ["mp3", "wav", "ogg", "aac", "m4a", "flac", "wma", "opus", "aiff", "aif", "weba", "mid"]
export const presentationExtensions = ["ppt", "pptx", "key"]
// formats PowerPoint/Keynote can play as a slideshow (Controller mode only; the rendered import stays .pptx)
export const controllerExtensions = ["ppt", "pptx", "pptm", "pps", "ppsx", "ppsm", "pot", "potx", "potm", "odp", "key"]
/** where a dropped presentation file goes: .pptx stays on the rendered import (ADR 0004), other slideshow formats become a Controller show */
export function getPresentationDropKind(extension: string): "rendered" | "controller" | null {
    const ext = extension.toLowerCase()
    if (ext === "pptx") return "rendered"
    return controllerExtensions.includes(ext) ? "controller" : null
}
export const mediaExtensions = [...videoExtensions, ...imageExtensions]
