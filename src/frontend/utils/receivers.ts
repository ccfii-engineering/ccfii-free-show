import { get } from "svelte/store"
import { pptLaunch } from "../components/show/ppt/pptLaunchInstance"
import { CLOUD, CONTROLLER, NDI, OUTPUT, OUTPUT_STREAM, REMOTE, STAGE } from "../../types/Channels"
import type { ClientMessage } from "../../types/Socket"
import type { OutputStateHealth } from "../../types/OutputState"
import { AudioAnalyser } from "../audio/audioAnalyser"
import { AudioAnalyserMerger } from "../audio/audioAnalyserMerger"
import { setEqualizerEnabled, updateEqualizerBands } from "../audio/audioEqualizer"
import { publishPlaybackReport } from "../outputState/playbackStore"
import { applyPlayingVideoAudio, filterLiveBackgroundUpdates, mergeOutputStates, outputsToClearOnDeactivate } from "../outputState/receiverPresentationState"
import { runAction } from "../components/actions/actions"
import { clone } from "../components/helpers/array"
import { checkNextAfterMedia } from "../components/helpers/showActions"
import { clearBackground } from "../components/output/clear"
import { receiveMainGlobal } from "../IPC/main"
import { updateMappedEntries } from "./mapStoreEntries"
import { getOutputReceiverSignature } from "./outputSignatures"
import { setOutputs, updateOutputs } from "../outputState/outputs.svelte"
import { setMedia } from "../mediaState/media.svelte"
import { setShowsCache } from "../showsCacheState/showsCache.svelte"
import {
    actions,
    activePopup,
    activeProject,
    activeShow,
    activeTimers,
    alertMessage,
    allOutputs,
    audioChannelsData,
    audioData,
    categories,
    closeAd,
    colorbars,
    customMessageCredits,
    customMetadata,
    draw,
    drawSettings,
    drawTool,
    driveData,
    dynamicValueData,
    effects,
    equalizerConfig,
    events,
    gain,
    groups,
    livePrepare,
    metronome,
    metronomeTimer,
    ndiData,
    outputDisplay,
    outputs,
    outputSlideCache,
    outputState,
    outputStateHealth,
    overlays,
    playerVideos,
    playingAudioPaths,
    playingVideos,
    popupData,
    previewBuffers,
    projects,
    shows,
    slideTimelineSpeedMultiplier,
    slideVideoData,
    special,
    stageShows,
    styles,
    templates,
    timeFormat,
    timers,
    transitionData,
    variables,
    videosData,
    videosTime,
    visualizerData,
    volume,
    outputRuntimeActive
} from "../stores"
import { newToast } from "./common"
import { syncDrive } from "./drive"
import { setLanguage } from "./language"
import { sendInitialOutputData } from "./listeners"
import { receive, send } from "./request"
import { closeApp, save } from "./save"
import { client } from "./sendData"
import { playFolder, previewShortcuts } from "./shortcuts"
import { restartOutputs } from "./updateSettings"
import { publishNeededOutputState } from "../outputState/runtime"

export function setupMainReceivers() {
    receiveMainGlobal()

    receive(OUTPUT, receiveOUTPUTasMAIN)
    receive(NDI, receiveNDI)
    receive(CLOUD, receiveCLOUD)
}

export function remoteListen() {
    // FROM CLIENT (EXPRESS SERVERS)
    window.api.receive(REMOTE, (msg: ClientMessage) => client(REMOTE, msg))
    window.api.receive(STAGE, (msg: ClientMessage) => client(STAGE, msg))
    window.api.receive(CONTROLLER, (msg: ClientMessage) => client(CONTROLLER, msg))
    window.api.receive(OUTPUT_STREAM, (msg: ClientMessage) => client(OUTPUT_STREAM, msg))
}

// OUTPUT

const clearing: string[] = []
const receiveOUTPUTasMAIN: any = {
    BUFFER: ({ id, time, buffer, size }) => {
        // this will infinitely increace if this is not in place
        const timeSinceSent = Date.now() - time
        if (timeSinceSent > 100) return // skip frames if overloaded

        previewBuffers.update((a) => {
            a[id] = { buffer, size }
            return a
        })
    },
    OUTPUTS: (a: any) => setOutputs(a),
    RESTART: ({ id }) => restartOutputs(id),
    // DISPLAY: (a: any) => outputDisplay.set(a.enabled),
    OUTPUT_STATE: (newStates: { id: string; active: boolean | "invisible" }[]) => {
        outputsToClearOnDeactivate(newStates, get(outputs)).forEach((id) => clearBackground(id))
        // mirror runtime activation into output windows (#19): they need the rising edge to
        // start a fresh playback generation after close/reopen
        newStates.forEach((newState) => send(OUTPUT, ["OUTPUT_ACTIVE"], { [newState.id]: newState.active === true }))
        outputState.update((current) => {
            const { states, display } = mergeOutputStates(current, newStates, get(outputs))
            if (display !== undefined) outputDisplay.set(display)
            return states
        })
    },
    ACTION_MAIN: (a: { id: string }) => runAction(get(actions)[a.id]),
    AUDIO_MAIN: (data: any) => {
        if (!data.id) return

        if (data.channels) AudioAnalyserMerger.addChannels(data.id, data.channels)

        playingVideos.update((playingVideo) => applyPlayingVideoAudio(playingVideo, data, get(outputs)))

        if (data.stop && !AudioAnalyser.shouldAnalyse()) {
            AudioAnalyserMerger.stop()
        }
    },
    MOVE: (data) => {
        updateOutputs((a) => {
            if (!a[data.id] || a[data.id].boundsLocked) return a
            return updateMappedEntries(a, [data.id], (entry) => ({ ...entry, bounds: data.bounds }))
        })
    },
    UPDATE_OUTPUTS_DATA: ({ key, value, id, autoSave }) => {
        updateOutputs((a) => {
            const ids = id ? [id] : Object.keys(get(outputs))
            return updateMappedEntries(a, ids, (entry) => ({ ...entry, [key]: value }))
        })
        if (autoSave) save()
    },
    REQUEST_DATA_MAIN: ({ id }: { id: string }) => sendInitialOutputData(id),
    OUTPUT_STATE_NEEDED: publishNeededOutputState,
    OUTPUT_STATE_HEALTH: (health: OutputStateHealth) => {
        outputStateHealth.update((current) => {
            const previous = current[health.outputId]
            if (previous?.status !== health.status) {
                if (health.status === "recovering") newToast(`Output ${health.outputId} stopped acknowledging state; recreating it once.`)
                else if (health.status === "unhealthy") newToast(`Output ${health.outputId} is not synchronizing. Restart or disable this output.`)
                else if (health.status === "render_failed") newToast(`Output ${health.outputId} could not render revision ${health.revision ?? "unknown"}.`)
                else if (health.status === "healthy" && previous && previous.status !== "syncing") newToast(`Output ${health.outputId} synchronization recovered.`)
            }
            return { ...current, [health.outputId]: health }
        })
    },
    MAIN_LOG: (msg: any) => console.info(msg),
    MAIN_DATA: (msg: any) => {
        const filtered = filterLiveBackgroundUpdates(msg, get(outputs))
        if (!filtered) return
        videosData.update((a) => ({ ...a, ...filtered }))
    },
    MAIN_TIME: (msg: any) => {
        const filtered = filterLiveBackgroundUpdates(msg, get(outputs))
        if (!filtered) return
        videosTime.update((a) => ({ ...a, ...filtered }))
    },
    PLAYBACK_STATE: (msg: any) => publishPlaybackReport(msg),
    // the output window drew the first frame of the PowerPoint window capture
    MAIN_PPT_FRAME: (msg: { id?: string; outputId?: string; token?: string }) => pptLaunch.onFrame({ path: msg?.id || "", outputId: msg?.outputId || "", token: msg?.token || "" }),
    MAIN_VIDEO_ENDED: async (msg) => {
        if (!msg || clearing.includes(msg.id)) return
        clearing.push(msg.id)
        setTimeout(() => clearing.splice(clearing.indexOf(msg.id), 1), msg.duration || 1000)

        const background = get(outputs)[msg.id]?.out?.background
        const videoPath: string = background?.path || background?.id || ""
        if (!videoPath) return

        // project media folder
        if (background?.folderPath) {
            playFolder(background.folderPath)
            return
        }

        // check and execute next after media regardless of loop
        if ((await checkNextAfterMedia(videoPath, "media", msg.id)) || msg.loop) return

        if (get(special).clearMediaOnFinish === false) return

        setTimeout(() => {
            // double check that output is still the same
            const newVideoPath: string = get(outputs)[msg.id]?.out?.background?.path || get(outputs)[msg.id]?.out?.background?.id || ""
            if (newVideoPath !== videoPath) return

            clearBackground(msg.id)
        }, 200) // WAIT FOR NEXT AFTER MEDIA TO FINISH
    },
    // stage
    MAIN_REQUEST_VIDEO_DATA: (data: any) => {
        if (!data.id) return
        send(OUTPUT, ["VIDEO_DATA"], { id: data.id, data: get(videosData), time: get(videosTime) })
    },
    ALERT_MAIN: (data: string) => {
        if (!data) return

        alertMessage.set(data)
        activePopup.set("alert")
    },
    MAIN_SHORTCUT: (data: { key: string }) => {
        if (previewShortcuts[data.key]) {
            previewShortcuts[data.key]({ ...data, preventDefault: () => "" })
        }
    },
    MAIN_SHOWS_DATA: () => send(OUTPUT, ["SHOWS_DATA"], get(shows)),
    MAIN_SLIDE_VIDEO: (data: { id: string; path: string; data: any }) => {
        slideVideoData.update((a) => {
            if (!a[data.id]) a = { [data.id]: {} }
            a[data.id][data.path] = data.data
            return a
        })
    }
}

let previousOutputs = ""
export const receiveOUTPUTasOUTPUT: any = {
    OUTPUT_ACTIVE: (msg: any) => outputRuntimeActive.set({ ...get(outputRuntimeActive), ...msg }),
    OUTPUTS: (a: any) => {
        // output.ts - only current output data is sent
        const id = Object.keys(a)[0]
        if (!id) {
            setOutputs(a)
            return
        }

        // only update if there are any changes in this output
        const newOutputs = getOutputReceiverSignature(a, id)
        if (previousOutputs === newOutputs) return

        setOutputs(a)
        previousOutputs = newOutputs
    },
    ALL_OUTPUTS: (a: any) => {
        // used for stage mirror data (hacky fix)
        allOutputs.set(a)
    },
    // only received by stage screen outputs
    BUFFER: ({ id, time, buffer, size }) => {
        const timeSinceSent = Date.now() - time
        if (timeSinceSent > 100) return // skip frames if overloaded

        // WIP only receive the "output capture" from this outputs "stageOutput id"
        // let outputId = Object.keys(get(outputs))[0]
        // if (id !== outputId) return

        previewBuffers.update((a) => {
            a[id] = { buffer, size }
            return a
        })
    },
    CLOSE_AD: () => closeAd.set(true),
    LANGUAGE: (a: any) => setLanguage(a),
    STYLES: (a: any) => styles.set(a),
    // BACKGROUND: (a: any) => outBackground.set(a),
    TRANSITION: (a: any) => transitionData.set(a),
    // SLIDE: (a: any) => outSlide.set(a),
    // OVERLAYS: (a: any) => outOverlays.set(a),
    // OVERLAY: (a: any) => overlays.set(a),
    // COLOR: (a: any) => backgroundColor.set(a),
    // SCREEN: (a: any) => screen.set(a),
    SHOWS: (a: any) => setShowsCache(a),
    CATEGORIES: (a: any) => categories.set(a),

    TEMPLATES: (a: any) => templates.set(a),
    OVERLAYS: (a: any) => clone(overlays.set(a)),
    EVENTS: (a: any) => events.set(a),
    GROUPS: (a: any) => groups.set(a),

    DRAW: (a: any) => draw.set(a.data),
    DRAW_TOOL: (a: any) => drawTool.set(a.data),
    DRAW_SETTINGS: (a: any) => drawSettings.set(a),
    VISUALIZER_DATA: (a: any) => visualizerData.set(a),
    MEDIA: (a: any) => setMedia(a),
    OUT_SLIDE_CACHE: (a: any) => outputSlideCache.set(a),
    CUSTOM_METADATA: (a: any) => customMetadata.set(a),
    CUSTOM_CREDITS: (a: any) => customMessageCredits.set(a),
    EFFECTS: (a: any) => clone(effects.set(a)),
    TIMERS: (a: any) => clone(timers.set(a)),
    VARIABLES: (a: any) => clone(variables.set(a)),
    TIME_FORMAT: (a: any) => timeFormat.set(a),
    SPECIAL: (a: any) => clone(special.set(a)),
    SLIDE_TIMELINE_SPEED_MULTIPLIER: (a: any) => slideTimelineSpeedMultiplier.set(a),
    ACTIVE_TIMERS: (a: any) => activeTimers.set(a),
    // POSITION: (a: any) => outputPosition.set(a),
    PLAYER_VIDEOS: (a: any) => playerVideos.set(a),
    STAGE: (a: any) => stageShows.set(a),

    // for dynamic values
    PROJECTS: (a: any) => projects.set(a),
    ACTIVE_PROJECT: (a: any) => activeProject.set(a),
    SHOWS_DATA: (a: any) => shows.set(a),

    // stage & dynamic value (video)
    VIDEO_DATA: (data) => {
        videosData.set(data.data)
        videosTime.set(data.time)
    },

    VOLUME: (a: any) => volume.set(a),
    GAIN: (a: any) => gain.set(a),
    AUDIO_CHANNELS_DATA: (a: any) => audioChannelsData.set(a),

    EQUALIZER_CONFIG: (a: any) => {
        equalizerConfig.set(a)
        setEqualizerEnabled(a.enabled)
        updateEqualizerBands(a.bands)
    },

    METRONOME: (a: any) => metronome.set(a),
    METRONOME_TIMER: (a: any) => metronomeTimer.set(a),

    // dynamic values
    PLAYING_AUDIO: (a: any) => playingAudioPaths.set(a),
    AUDIO_DATA: (a: any) => audioData.set(a),
    DYNAMIC_VALUE_DATA: (a: any) => dynamicValueData.set(a),

    COLORBARS: (a: any) => colorbars.set(a),
    LIVE_PREPARE: (a: any) => livePrepare.set(a)
}

// NDI

const receiveNDI: any = {
    SEND_DATA: (msg) => {
        if (!msg?.id) return

        ndiData.update((a) => {
            a[msg.id] = msg

            return a
        })
    }
}

// CLOUD

const receiveCLOUD = {
    DRIVE_CONNECT: ({ status, error }: any) => {
        if (error) {
            newToast(error)
            return
        }
        if (status !== "connected") return

        // WIP set connected status, and see in settings

        if (get(driveData)?.mainFolderId) {
            driveData.update((a) => {
                a.initializeMethod = "done"
                return a
            })

            syncDrive(false, false, true)
            return
        }

        send(CLOUD, ["GET_MAIN_FOLDER"], { method: get(driveData).initializeMethod })
    },
    GET_MAIN_FOLDER: ({ id, error, existingData }: any) => {
        if (error) {
            newToast(error)
            return
        }
        if (!id) return

        driveData.update((a) => {
            a.mainFolderId = id
            return a
        })

        let method = get(driveData).initializeMethod
        if (get(driveData).disableUpload) method = "download"
        if (!method) {
            // this is not needed for the shows, but for all the other data
            if (existingData) {
                activePopup.set("cloud_method")
                return
            }

            driveData.update((a) => {
                a.initializeMethod = existingData ? "done" : "upload"
                return a
            })
        }

        syncDrive(true)
    },
    SYNC_DATA: ({ changes, closeWhenFinished }) => {
        if (changes.error) {
            newToast(changes.error)
            if (!closeWhenFinished) return
        }

        if (closeWhenFinished) {
            popupData.set(changes)
            activePopup.set("cloud_update")

            // timeout so user can see the sync has finished before it closes!
            setTimeout(closeApp, 800)
            return
        }

        driveData.update((a) => {
            a.initializeMethod = "done"
            return a
        })

        if (!changes.length) {
            newToast("cloud.sync_complete")

            if (get(activePopup) !== "cloud_update") return

            popupData.set({})
            activePopup.set(null)

            return
        }

        // reload shows cache (because there could be some changes)
        setShowsCache({})
        activeShow.set(null)

        // show completed toast
        newToast("cloud.sync_complete")

        // show popup if manually syncing
        if (get(activePopup) === "cloud_update") {
            popupData.set(changes)
            // activePopup.set("cloud_update")
        }

        // hide sync popup on startup/close sync
        // popupData.set({})
        // activePopup.set(null)
    }
}
