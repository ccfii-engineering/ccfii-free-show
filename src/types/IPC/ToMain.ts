import type { ICommonTagsResult } from "music-metadata"
import type { RtmpStatus } from "../Output"
import type { ContentProviderId } from "../../electron/contentProviders/base/types"
import type { FileFolder } from "../Main"
import type { ImportSource, TrimmedShows } from "../Show"
import type { IPCRequestMetadata } from "./Request"

export enum ToMain {
    ALERT = "ALERT",
    TOAST = "TOAST",
    MENU = "MENU",
    API = "API",
    SPELL_CHECK = "SPELL_CHECK",
    BACKUP = "BACKUP",
    RECENTLY_ADDED_FILES = "RECENTLY_ADDED_FILES",
    PRESENTATION_STATE = "PRESENTATION_STATE",
    CAPTURE_CANVAS = "CAPTURE_CANVAS",
    REPLACE_MEDIA_PATHS = "REPLACE_MEDIA_PATHS",
    LESSONS_DONE = "LESSONS_DONE",
    IMAGES_TO_SHOW = "IMAGES_TO_SHOW",
    MEDIA_DOWNLOAD_PROGRESS = "MEDIA_DOWNLOAD_PROGRESS",
    PDF_IMPORT_PROGRESS = "PDF_IMPORT_PROGRESS",
    PDF_RENDER_OPEN = "PDF_RENDER_OPEN",
    PDF_RENDER_PAGE = "PDF_RENDER_PAGE",
    PDF_RENDER_CLOSE = "PDF_RENDER_CLOSE",
    RTMP_STATUS = "RTMP_STATUS",
    // Unified provider callbacks
    PROVIDER_CONNECT = "PROVIDER_CONNECT",
    PROVIDER_PROJECTS = "PROVIDER_PROJECTS",
    WEBSOCKET = "WEBSOCKET",
    AUDIO_METADATA = "AUDIO_METADATA",
    GET_DYNAMIC_VALUES = "GET_DYNAMIC_VALUES",
    // Main
    IMPORT2 = "IMPORT2",
    SHOW2 = "SHOW2",
    SAVE2 = "SAVE2",
    REFRESH_SHOWS2 = "REFRESH_SHOWS2",
    RESTORE2 = "RESTORE2",
    API_TRIGGER2 = "API_TRIGGER2",
    OPEN_FOLDER2 = "OPEN_FOLDER2",
    OPEN_FILE2 = "OPEN_FILE2",
    RECEIVE_MIDI2 = "RECEIVE_MIDI2",
    // Indexer streaming
    READ_FOLDER_BATCH = "READ_FOLDER_BATCH",
    SHOWS_REFRESH_BATCH = "SHOWS_REFRESH_BATCH"
}
export interface ToMainSendPayloads {
    [ToMain.ALERT]: string
    [ToMain.TOAST]: string
    [ToMain.MENU]: string
    [ToMain.API]: { action: string; data?: any }
    [ToMain.SPELL_CHECK]: { misspelled: string; suggestions: string[] }
    [ToMain.BACKUP]: { finished: boolean; path: string }
    [ToMain.RECENTLY_ADDED_FILES]: { paths: string[] }
    [ToMain.PRESENTATION_STATE]: ({ id: string; stat: any; info: any } | Record<string, never>) & { token?: string } // no id = no live deck; token = launch token
    [ToMain.CAPTURE_CANVAS]: { input: string; output: string; size: any; extension: string; config: any; id: string }
    [ToMain.REPLACE_MEDIA_PATHS]: any[]
    [ToMain.LESSONS_DONE]: { showId: string; status: { finished: number; failed: number } }
    [ToMain.IMAGES_TO_SHOW]: { images: string[]; name: string; source?: ImportSource }
    [ToMain.MEDIA_DOWNLOAD_PROGRESS]: { url: string; progress: number; total: number; status: "downloading" | "complete" | "error"; name?: string }
    [ToMain.PDF_IMPORT_PROGRESS]: { filePath: string; name: string; progress: number; total: number; status: "importing" | "complete" | "error"; message?: string; jobId?: string }
    [ToMain.PDF_RENDER_OPEN]: { jobId: string; pdfPath: string }
    [ToMain.PDF_RENDER_PAGE]: { jobId: string; pageIndex: number; maxWidth: number; maxHeight: number; maxPixels: number; format: "png" }
    [ToMain.PDF_RENDER_CLOSE]: { jobId: string }
    [ToMain.RTMP_STATUS]: { outputId: string; destinations: RtmpStatus }
    // Unified provider callbacks
    [ToMain.PROVIDER_CONNECT]: { providerId: ContentProviderId; success: boolean; isFirstConnection?: boolean }
    [ToMain.PROVIDER_PROJECTS]: { providerId: ContentProviderId; categoryName: string; shows: any; projects: any; pcoPlans?: { planId: string; serviceTypeId: string; name: string; date: string }[] }
    [ToMain.WEBSOCKET]: "connected"
    [ToMain.AUDIO_METADATA]: { filePath: string; metadata: ICommonTagsResult }
    [ToMain.GET_DYNAMIC_VALUES]: string[]
    ///
    [ToMain.IMPORT2]: { channel: string; data: ({ content: Buffer | string | object; name?: string; extension?: string } | string)[]; custom?: any }
    [ToMain.SHOW2]: { error?: string; err?: NodeJS.ErrnoException; id: string }
    [ToMain.SAVE2]: { closeWhenFinished: boolean; customTriggers: any }
    [ToMain.REFRESH_SHOWS2]: TrimmedShows
    [ToMain.RESTORE2]: { starting?: boolean; finished?: boolean }
    [ToMain.API_TRIGGER2]: { action: string; returnId: string; data: any }
    [ToMain.OPEN_FOLDER2]: { channel: string; path: string }
    [ToMain.OPEN_FILE2]: { channel: string; id: string; files: string[]; content: { [key: string]: string } }
    [ToMain.RECEIVE_MIDI2]: { id: string; values: any; type: "noteon" | "noteoff" | "control" }
    // Indexer streaming
    [ToMain.READ_FOLDER_BATCH]: { requestId: string; batchSequence: number; ownerId: number; entries: FileFolder[] }
    [ToMain.SHOWS_REFRESH_BATCH]: { trimmed: TrimmedShows }
}

export interface ToMainReturnPayloads {
    [ToMain.API]: Promise<any>
    [ToMain.GET_DYNAMIC_VALUES]: Promise<{ [key: string]: string }>
    [ToMain.READ_FOLDER_BATCH]: { requestId: string; batchSequence: number; ownerId: number; accepted: true }
    [ToMain.PDF_RENDER_OPEN]: { pageCount: number; rendererVersion: string }
    [ToMain.PDF_RENDER_PAGE]: { png: ArrayBuffer; width: number; height: number }
    [ToMain.PDF_RENDER_CLOSE]: { closed: true }
}

///////////

// export type ToMainSendValue<ID extends ToMain, V> = ID extends keyof ToMainSendPayloads ? (ToMainSendPayloads[ID] extends V ? V : never) : never
// export type ToMainSendValue<ID extends ToMain, V> = Extract<, V>
export type ToMainSendValue<ID extends ToMain> = ID extends keyof ToMainSendPayloads ? ToMainSendPayloads[ID] : never

export type ToMainReceiveData<ID extends ToMain> = ID extends keyof ToMainSendPayloads ? ToMainSendPayloads[ID] : undefined
export type ToMainReceiveValue<ID extends ToMain = ToMain> = {
    channel: ID
    data: ToMainReceiveData<ID>
    ipcRequest?: IPCRequestMetadata
}
