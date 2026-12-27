import { randomUUID } from "node:crypto"
import { CONTROL_WINDOW_MS, internetCommandExpired } from "../common/internetControl"
import type { OutSlide } from "../types/Show"
import type { Clients, Message } from "../types/Socket"

// Construct a new message. Client-supplied ownership, api, send and routing
// fields never cross the desktop boundary. Unknown protocol additions are off.
const remoteReads = new Set(["OUT_DATA", "PROJECTS", "GET_OVERLAYS", "GET_TEMPLATES"])
const nonControlRequests = new Set([...remoteReads, "PASSWORD", "ACCESS", "GET_SHOW", "GET_SCRIPTURE", "SEARCH_SCRIPTURE", "MEDIA_CANCEL", "MEDIA_LIST", "MEDIA_THUMBNAIL", "API:get_thumbnail", "API:get_output", "API:get_cleared", "API:get_playing_audio_data", "API:get_playing_audio_time", "API:get_playing_video_state", "PRESENTER_SUBSCRIBE", "PRESENTER_UNSUBSCRIBE", "PRESENTER_THUMBNAIL", "OUTPUT_FRAME"])
const remoteCommands = new Set(["next_slide", "previous_slide", "clear_all", "clear_background", "clear_slide", "clear_overlays", "get_output", "get_cleared", "get_playing_audio_data", "get_playing_audio_time", "get_playing_video_state", "toggle_playing_media", "toggle_media_loop", "toggle_media_mute", "scripture_next", "scripture_previous"])
const remoteReplies = new Set([
    "SHOWS",
    "SHOW",
    "OUT",
    "OUT_DATA",
    "PROJECTS",
    "PROJECT",
    "FOLDERS",
    "CATEGORIES",
    "PPT_STATE",
    "PPT_IMAGES",
    "SCRIPTURE",
    "ACTIVE_SCRIPTURE",
    "GET_SCRIPTURE",
    "SEARCH_SCRIPTURE",
    "OVERLAYS",
    "OVERLAY_CATEGORIES",
    "GET_OVERLAYS",
    "GET_TEMPLATES",
    "TEMPLATES",
    "TEMPLATE_CATEGORIES",
    "OUTPUT_STYLE_TEMPLATE",
    "MEDIA_PAGE",
    "MEDIA_ERROR",
    "MEDIA_THUMBNAIL_RESULT",
    "MEDIA_PLAY_RESULT",
    "API:get_thumbnail",
    "API:get_cleared",
    "API:get_playing_audio_data",
    "API:get_playing_audio_time",
    "API:get_playing_video_state",
    "API:toggle_media_loop"
])
const stageGlobal = new Set(["TIMERS", "ACTIVE_TIMERS", "VARIABLES", "EVENTS", "DATA", "SWITCH", "LANGUAGE"])
const controllerReplies = new Set(["PRESENTER_STATE", "PRESENTER_THUMBNAIL_RESULT", "PPT_IMAGES", "OUTPUT_FRAME"])

function boundedString(value: unknown, max = 256): value is string {
    return typeof value === "string" && value.length <= max
}

function key(value: unknown): value is string {
    return boundedString(value) && !!value && !(value in Object.prototype) && !/[\\/\0]/.test(value) && !value.includes("..")
}

function isIndex(value: number) {
    return Number.isSafeInteger(value) && value >= 0 && value <= 1000000
}

function remoteRequest(channel: string, data: any): Message | undefined {
    if (remoteReads.has(channel) || (channel.startsWith("API:") && remoteCommands.has(channel.slice(4)))) return { channel, data: null }
    if ((channel === "SHOW" || channel === "GET_SHOW") && key(data)) return { channel, data }
    if (channel === "OUT" && (data === null || data === "clear" || isIndex(data))) return { channel, data }
    if (!data || typeof data !== "object") return
    const { id, requestId, path, showId, layoutId, token } = data
    if (channel === "GET_SCRIPTURE" && key(id)) {
        const { bookKey, bookIndex, chapterKey, chapterIndex } = data
        if ([bookKey, bookIndex, chapterKey, chapterIndex].every((n) => n === undefined || isIndex(n))) return { channel, data: { id, bookKey, bookIndex, chapterKey, chapterIndex } }
    }
    if (channel === "SEARCH_SCRIPTURE" && key(id) && boundedString(data.searchTerm) && ["reference", "text", undefined].includes(data.searchType) && (data.bookFilter === undefined || isIndex(data.bookFilter) || boundedString(data.bookFilter))) return { channel, data: { id, searchTerm: data.searchTerm, searchType: data.searchType, bookFilter: data.bookFilter } }
    if (channel === "API:start_scripture" && key(id) && boundedString(data.reference, 1024)) return { channel, data: { id, reference: data.reference } }
    if (channel === "API:index_select_slide" && key(showId) && (!layoutId || key(layoutId)) && isIndex(data.index)) return { channel, data: { showId, layoutId, index: data.index } }
    if (channel === "API:change_layout" && key(showId) && key(layoutId)) return { channel, data: { showId, layoutId } }
    if (["API:ppt_next", "API:ppt_previous"].includes(channel) && key(token)) return { channel, data: { token } }
    if (["API:id_select_overlay", "API:clear_overlay"].includes(channel) && key(id)) return { channel, data: { id } }
    if (["API:audio_seekto", "API:video_seekto"].includes(channel) && Number.isFinite(data.seconds) && data.seconds >= 0) return { channel, data: { seconds: data.seconds } }
    if (channel === "MEDIA_CANCEL" && key(requestId)) return { channel, data: { requestId } }
    if (!boundedString(path, 4096)) return
    if (["API:get_thumbnail", "API:play_audio", "API:pause_audio", "API:stop_audio", "API:play_media"].includes(channel)) return { channel, data: { path } }
    if (!key(requestId)) return
    if (channel === "MEDIA_LIST" && isIndex(data.page) && (data.cursor === undefined || boundedString(data.cursor))) return { channel, data: { requestId, path, page: data.page, cursor: data.cursor } }
    if (channel === "MEDIA_THUMBNAIL") return { channel, data: { requestId, path } }
    if (channel === "MEDIA_PLAY") return { channel, data: { requestId, path, loop: typeof data.loop === "boolean" ? data.loop : undefined, muted: typeof data.muted === "boolean" ? data.muted : undefined } }
    return
}

// Stage follows slide position and reveals. Only temporary scripture slides
// carry their own content instead of looking it up in SHOW_DATA.
function stageSlide(slide?: OutSlide | null) {
    if (!slide) return null
    const { id, layout, index, type, itemClickReveal, revealCount } = slide
    const display = { id, layout, index, type, itemClickReveal, revealCount }
    if (id !== "temp") return display
    return { ...display, tempItems: slide.tempItems, previousSlides: slide.previousSlides, nextSlides: slide.nextSlides }
}

export class InternetPeer {
    private windows = new Map<string, number>()
    private lastSequence = 0
    private entered = false
    private layout = ""
    private pendingLayout = ""
    private output = ""
    private mirrors: string[] = []
    private subscribed = new Map<string, number>()
    private presenter = false
    private lastCapture = 0

    constructor(
        readonly id: string,
        readonly app: Clients
    ) {}

    get changingLayout() {
        return !!this.layout
    }

    // A token has to reach this viewer and come back before the desktop's
    // deadline. Neither the relay nor a viewer clock can extend its lifetime.
    issueWindow() {
        const now = Date.now()
        for (const [token, deadline] of this.windows) {
            if (internetCommandExpired(deadline, now)) this.windows.delete(token)
        }
        const controlWindow = randomUUID()
        this.windows.set(controlWindow, now + CONTROL_WINDOW_MS)
        return { controlWindow }
    }

    request(message: Message & { controlWindow?: string; sequence?: number }): Message | undefined {
        const clean = this.validate(message)
        if (!clean || this.app === "STAGE" || nonControlRequests.has(clean.channel) || (clean.channel === "OUT" && clean.data === null)) return clean

        const { controlWindow, sequence } = message
        const deadline = controlWindow && this.windows.get(controlWindow)
        const now = Date.now()
        if (!deadline || internetCommandExpired(deadline, now) || typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= this.lastSequence) return
        this.lastSequence = sequence
        return { ...clean, internetDeadline: deadline }
    }

    private validate({ channel, data }: Message): Message | undefined {
        if (!boundedString(channel, 64)) return
        if (this.app === "REMOTE") {
            if (!this.entered) {
                if (channel === "PASSWORD") return { channel, data: null }
                if (channel === "ACCESS" && boundedString(data, 512)) return { channel, data }
                return
            }
            return remoteRequest(channel, data)
        }
        if (this.app === "STAGE") {
            if (channel === "LAYOUTS") return { channel, data: null }
            if (channel === "LAYOUT" && !this.pendingLayout && key(data?.id) && boundedString(data.password ?? "", 512)) {
                this.pendingLayout = data.id
                return { channel, data: { id: data.id, password: data.password } }
            }
            if (!this.layout) return
            if (channel === "OUT" && (!data?.id || data.id === this.layout)) return { channel, data: { id: this.layout } }
            if (channel === "SHOW_DATA") return { channel, data: null }
            if (channel === "REQUEST_PROGRESS" && this.output && (!data?.outputId || data.outputId === this.output)) return { channel, data: { outputId: this.output } }
            if (channel === "STREAM_UNSUBSCRIBE") {
                this.subscribed.clear()
                return { channel, data: null }
            }
            if (channel === "STREAM_SUBSCRIBE" && this.mirrors.includes(data?.outputId)) {
                this.subscribed.set(data.outputId, Date.now() + 10000)
                return { channel, data: { outputId: data.outputId } }
            }
        }
        if (this.app === "CONTROLLER") {
            if (channel === "PRESENTER_SUBSCRIBE" || channel === "PRESENTER_UNSUBSCRIBE") {
                this.presenter = channel === "PRESENTER_SUBSCRIBE"
                this.output = ""
                return { channel, data: null }
            }
            if (channel === "ACTION" && ["next", "previous", "clear", "clear_painting", "ppt_next", "ppt_previous"].includes(data?.id) && (!data.id.startsWith("ppt_") || key(data.token))) return { channel, data: { id: data.id, token: boundedString(data.token) ? data.token : undefined } }
            if (channel === "PRESENTER_THUMBNAIL" && key(data?.assetId) && isIndex(data.revision)) return { channel, data: { assetId: data.assetId, revision: data.revision } }
            if (channel === "FOCUS" && data && [null, undefined, "focus", "pointer", "zoom", "particles", "fill", "paint"].includes(data.tool)) {
                const { offset, tool } = data
                if (offset === null || [offset?.x, offset?.y].every((v) => Number.isFinite(v) && Math.abs(v) <= 2)) return { channel, data: { offset: offset && { x: offset.x, y: offset.y }, tool } }
            }
            if (channel === "OUTPUT_FRAME" && this.output && this.output === data?.outputId && Date.now() - this.lastCapture >= 100) {
                this.lastCapture = Date.now()
                return { channel, data: { outputId: this.output } }
            }
        }
        return
    }

    // Construct the wire reply here so the LAN Output (including streaming
    // credentials) cannot cross the relay on either initial or live updates.
    reply(message: Message): Message | undefined {
        if (!this.allowsReply(message)) return
        const { channel, data } = message
        if (this.app === "STAGE") {
            if (channel === "OUT") return { channel, data: { id: this.output, out: { slide: stageSlide(data.out?.slide) } } }
            if (channel === "OUT_SLIDE_CACHE") {
                const slide = stageSlide(data?.[this.output])
                return { channel, data: slide ? { [this.output]: slide } : {} }
            }
        }
        return { channel, data }
    }

    // Only the renderer can issue an INTERNET_LAYOUT grant, immediately after
    // validating the layout password. Never infer access from a broadcast.
    private allowsReply({ channel, data, id }: Message): boolean {
        if (id && id !== this.id) return false
        if (this.app === "REMOTE") {
            if (channel === "ACCESS" && id) this.entered = true
            if (["PASSWORD", "ACCESS", "ERROR"].includes(channel)) return !!id
            return channel === "LANGUAGE" || (this.entered && remoteReplies.has(channel))
        }
        if (this.app === "STAGE") {
            if (channel === "ERROR" && id) this.pendingLayout = ""
            if (channel === "LAYOUTS" || channel === "ERROR") return !!id
            if (channel === "INTERNET_LAYOUT" && id && this.pendingLayout && this.pendingLayout === data.layout) {
                this.layout = this.pendingLayout
                this.pendingLayout = ""
                this.output = data.output
                this.mirrors = data.mirrors
                return false
            }
            if (!this.layout) return false
            if (channel === "STREAM_FRAME") return !!id && (this.subscribed.get(data.id) || 0) > Date.now()
            if (channel === "OUT") return !!id && typeof data?.id === "string" && this.output === data.id
            if (channel === "LAYOUT") return !!id && this.layout === data.id && !data.disabled
            if (stageGlobal.has(channel)) return true
            return !!id && ["BACKGROUND", "MEDIA", "SHOW_DATA", "PPT_STATE", "REQUEST_PROGRESS", "OUT_SLIDE_CACHE"].includes(channel)
        }
        if (this.app === "CONTROLLER" && this.presenter && id && controllerReplies.has(channel)) {
            if (channel === "PRESENTER_STATE") this.output = data.outputId || ""
            if (channel === "OUTPUT_FRAME") return data.outputId === this.output
            return true
        }
        return this.app === "OUTPUT_STREAM" && channel === "STREAM"
    }
}
