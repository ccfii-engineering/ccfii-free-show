import type { LayoutRef, OutSlide, Show, Slide } from "../Show"

export type RemoteMediaKind = "folder" | "image" | "video" | "audio"
export type RemoteMediaErrorCode = "busy" | "invalid_path" | "cursor_expired" | "restart_required" | "not_media" | "too_large" | "unavailable"

export interface RemoteMediaItem {
    path: string
    name: string
    kind: RemoteMediaKind
    size: number
    modifiedAt: number
}

export const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024

export interface RemoteMediaBreadcrumb {
    path: string
    name: string
}

export interface RemoteMediaSelection {
    item: RemoteMediaItem
    location: string
    breadcrumbs: RemoteMediaBreadcrumb[]
    currentPath: string
    thumbnail: string
    loop: boolean
    muted: boolean
}

export interface RemoteMediaPageRequest {
    requestId: string
    path: string
    page: number
    cursor?: string
}

export interface RemoteMediaPlayRequest {
    requestId: string
    path: string
    loop?: boolean
    muted?: boolean
}

export interface RemoteMediaPageIPCRequest extends RemoteMediaPageRequest {
    connectionId: string
}

export interface RemoteMediaPage {
    requestId: string
    path: string
    parentPath: string
    page: number
    items: RemoteMediaItem[]
    nextCursor: string | null
    hasMore: boolean
}

export interface RemoteMediaPathRequest {
    path: string
    kind?: Exclude<RemoteMediaKind, "folder">
}

export interface RemoteMediaPathIPCRequest extends RemoteMediaPathRequest {
    connectionId: string
}

export interface RemoteMediaResolvedPath {
    path: string
    kind: Exclude<RemoteMediaKind, "folder">
    size: number
    modifiedAt: number
}

export interface RemoteMediaThumbnailRequest {
    path: string
}

export interface RemoteMediaThumbnailIPCRequest extends RemoteMediaThumbnailRequest {
    connectionId: string
}

export interface RemoteMediaThumbnail {
    path: string
    thumbnail: string
}

export interface RemoteMediaCloseRequest {
    connectionId: string
}

export type ControllerPresenterStatus = "slide" | "temp" | "cleared" | "empty"

export interface ControllerPresenterPreview {
    showId?: string
    showName?: string
    layoutId?: string
    index: number
    slide: Slide
    layoutSlide: LayoutRef | { id: ""; data: Record<string, never> }
    media: Show["media"]
    assets: Record<string, string>
    playback?: ControllerPresenterPlayback
}

export interface ControllerPresenterPlayback extends Pick<OutSlide, "line" | "revealCount" | "itemClickReveal"> {
    styleLines: number
}

export interface ControllerPresenterSnapshot {
    revision: number
    outputId: string
    status: ControllerPresenterStatus
    showId?: string
    showName?: string
    layoutId?: string
    current: ControllerPresenterPreview | null
    next: ControllerPresenterPreview | null
    notes: string
    atEnd: boolean
    /** a PowerPoint/Keynote deck is on air: its slide number, title and (in `notes`) speaker notes */
    ppt?: { position: number; slides: number; title: string; ended?: boolean; token?: string }
}

export type ControllerPresenterRequest = Record<string, never>

export interface ControllerPresenterThumbnailRequest {
    revision: number
    assetId: string
}

export interface ControllerPresenterThumbnailIPCRequest extends ControllerPresenterThumbnailRequest {
    connectionId: string
    path: string
}

export interface ControllerPresenterThumbnailResult extends ControllerPresenterThumbnailRequest {
    thumbnail: string
}
