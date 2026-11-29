import { get } from "svelte/store"
import { pptLaunch } from "../components/show/ppt/pptLaunchInstance"
import type { ContentProviderId } from "../../electron/contentProviders/base/types"
import type { ToMainSendPayloads } from "../../types/IPC/ToMain"
import { ToMain } from "../../types/IPC/ToMain"
import type { Project } from "../../types/Projects"
import type { Show, Slide } from "../../types/Show"
import { API_ACTIONS, triggerAction } from "../components/actions/api"
import { receivedMidi } from "../components/actions/midi"
import { menuClick } from "../components/context/menuClick"
import { generateScriptureShowFromReference } from "../components/drawer/bible/scripture"
import { getCurrentTimerValue } from "../components/drawer/timers/timers"
import { _getVariableValue, getDynamicValue } from "../components/edit/scripts/itemHelpers"
import { clone, keysToID } from "../components/helpers/array"
import { addDrawerFolder } from "../components/helpers/dropActions"
import { history } from "../components/helpers/history"
import { captureCanvas, getExtension, getFileName, removeExtension, setMediaTracks } from "../components/helpers/media"
import { closePdfRenderJob, openPdfRenderJob, renderPdfPage } from "../components/actions/pdfRenderJob"
import { getActiveOutputs } from "../components/helpers/output"
import { loadShows, saveTextCache } from "../components/helpers/setShow"
import { checkName, getGlobalGroup, getLabelId } from "../components/helpers/show"
import { joinTimeBig } from "../components/helpers/time"
import { defaultThemes } from "../components/settings/tabs/defaultThemes"
import { processTimecodeFrame, updateTimelineStatus, updateTimelineTime } from "../components/timeline/timecode"
import { importBibles } from "../converters/bible"
import { convertCalendar } from "../converters/calendar"
import { convertChordPro } from "../converters/chordpro"
import { convertCSV } from "../converters/csv"
import { convertEasyslides } from "../converters/easyslides"
import { convertEasyWorship } from "../converters/easyworship"
import { createImageShow } from "../converters/imageShow"
import { createCategory, importAction, importShow, importSpecific, importStage, importTemplate, setTempShows } from "../converters/importHelpers"
import { convertLessonsPresentation } from "../converters/lessonsChurch"
import { convertMediaShout } from "../converters/mediashout"
import { convertOpenLP } from "../converters/openlp"
import { convertOpenSong } from "../converters/opensong"
import { convertPowerpoint } from "../converters/powerpoint/powerpointImporter"
import { showPdfImportError } from "../converters/powerpoint/importJob"
import { addToProject, importProject, updateRecentlyAddedFiles } from "../converters/project"
import { convertProPresenter } from "../converters/propresenter"
import { convertQuelea } from "../converters/quelea"
import { convertSoftProjector } from "../converters/softprojector"
import { convertSongbeamerFiles } from "../converters/songbeamer"
import { convertTexts } from "../converters/txt"
import { convertVerseVIEW } from "../converters/verseview"
import { convertVideopsalm } from "../converters/videopsalm"
import { setMedia } from "../mediaState/media.svelte"
import { updateShowsCache } from "../showsCacheState/showsCache.svelte"
import {
    activeEdit,
    activePage,
    activePopup,
    activeProject,
    activeShow,
    activeTimers,
    alertMessage,
    audioData,
    contentProviderData,
    currentOutputSettings,
    dataPath,
    driveKeys,
    events,
    folders,
    lessonsLoaded,
    mediaDownloads,
    rtmpStatus,
    outputs,
    overlays,
    pdfImports,
    pdfImportControllers,
    popupData,
    presentationData,
    projects,
    projectTemplates,
    projectView,
    providerConnections,
    recentFiles,
    redoHistory,
    shows,
    showsCache,
    spellcheck,
    stageShows,
    templates,
    textCache,
    theme,
    themes,
    timers,
    undoHistory,
    usageLog,
    variables,
    windowState
} from "../stores"
import { setupCloudSync } from "../utils/cloudSync"
import { newToast } from "../utils/common"
import { confirmCustom } from "../utils/popup"
import { initializeClosing, saveComplete } from "../utils/save"
import { invalidateSearchIndex } from "../utils/searchFast"
import { updateSettings, updateSyncedSettings, updateThemeValues } from "../utils/updateSettings"
import type { MainReturnPayloads } from "./../../types/IPC/Main"
import { Main } from "./../../types/IPC/Main"
import { dispatchBatch, requestMainResult, sendMain } from "./main"

type MainHandler<ID extends Main | ToMain> = (data: ID extends keyof ToMainSendPayloads ? ToMainSendPayloads[ID] : ID extends keyof MainReturnPayloads ? Awaited<MainReturnPayloads[ID]> : undefined, signal?: AbortSignal) => void
export type MainResponses = {
    [ID in Main | ToMain]?: MainHandler<ID>
}

export const mainResponses: MainResponses = {
    // STORES
    [ToMain.SAVE2]: (a) => saveComplete(a),
    [Main.SETTINGS]: (a) => updateSettings(a),
    [Main.SYNCED_SETTINGS]: (a) => updateSyncedSettings(a),
    [Main.SHOWS]: async (a) => {
        const difference = Object.keys(a).length - Object.keys(get(shows)).length
        if (difference < 15 && Object.keys(get(shows)).length && difference > 0) {
            // get new shows & cache their content
            const newShowIds = Object.keys(a).filter((id) => !get(shows)[id])
            await loadShows(newShowIds)
            newShowIds.forEach((id) => saveTextCache(id, get(showsCache)[id]))
        }

        shows.set(a)
    },
    [Main.STAGE]: (a) => stageShows.set(a),
    [Main.PROJECTS]: (a) => {
        const projectsList = a.projects || {}

        // remove "Mark as played" on startup
        Object.values(projectsList).forEach((project) => {
            project?.shows?.forEach((item) => {
                delete item.played
            })
        })

        projects.set(projectsList)
        folders.set(a.folders || {})
        projectTemplates.set(a.projectTemplates || {})
    },
    [Main.OVERLAYS]: (a) => overlays.set(a),
    [Main.TEMPLATES]: (a) => templates.set(a),
    [Main.EVENTS]: (a) => events.set(a),
    [Main.MEDIA]: (a) => setMedia(a),
    [Main.THEMES]: (a) => {
        themes.set(Object.keys(a).length ? a : clone(defaultThemes))

        // update if themes are loaded after settings
        if (get(theme) !== "default") updateThemeValues(get(themes)[get(theme)])
    },
    [Main.DRIVE_API_KEY]: (a) => driveKeys.set(a),
    [Main.HISTORY]: (a) => {
        undoHistory.set(a.undo || [])
        redoHistory.set(a.redo || [])
    },
    [Main.CACHE]: (a) => {
        textCache.set(a.text || {})
        invalidateSearchIndex()
    },
    [Main.USAGE]: (a) => usageLog.set(a),

    // MAIN
    [ToMain.MENU]: (a) => menuClick(a),
    [ToMain.API]: async (a) => await API_ACTIONS[a.action]?.(a.data),
    [Main.DATA_PATH]: (a) => dataPath.set(a),
    [ToMain.ALERT]: (a) => {
        alertMessage.set(a || "")

        if (a === "error.display") {
            const outputIds = getActiveOutputs(get(outputs), false, true)
            currentOutputSettings.set(outputIds[0])
            popupData.set({ activateOutput: true })
            activePopup.set("choose_screen")
            return
        }

        activePopup.set("alert")
    },
    [ToMain.TOAST]: (a) => newToast(a),
    [ToMain.SPELL_CHECK]: (a) => spellcheck.set(a),
    [Main.CLOSE]: (a) => initializeClosing(a ?? false),
    [ToMain.RECEIVE_MIDI2]: (a) => receivedMidi(a),
    [Main.DELETE_SHOWS]: (a) => {
        if (!a.deleted.length) {
            newToast("toast.delete_shows_empty")
            return
        }

        alertMessage.set("<h3>Deleted " + a.deleted.length + " files</h3><br>● " + a.deleted.join("<br>● "))
        activePopup.set("alert")
    },
    [ToMain.REFRESH_SHOWS2]: (a) => {
        const oldCount = Object.keys(get(shows)).length
        const newCount = Object.keys(a).length

        shows.set(a)

        if (get(activePopup) || get(activePage) !== "settings") return
        alertMessage.set("<h3>Updated shows</h3><br>● Old shows: " + oldCount + "<br>● New shows: " + newCount)
        activePopup.set("alert")
    },
    [ToMain.READ_FOLDER_BATCH]: (data, signal) => {
        if (signal?.aborted) return
        dispatchBatch(data)
        return { requestId: data.requestId, batchSequence: data.batchSequence, ownerId: data.ownerId, accepted: true as const }
    },
    [ToMain.SHOWS_REFRESH_BATCH]: (data) => {
        // Stream show metadata into the live store as chunks arrive.
        // Terminal REFRESH_SHOWS2 still arrives and replaces atomically.
        const current = get(shows)
        shows.set({ ...current, ...data.trimmed })
    },
    [ToMain.BACKUP]: ({ finished, path }) => {
        if (!finished) return activePopup.set(null)

        console.info("Backed up to:", path)
        newToast("settings.backup_finished") // + ": " + path)
    },
    [ToMain.RESTORE2]: ({ finished, starting }) => {
        if (!finished) {
            if (get(activePopup) !== "initialize") activePopup.set(null)
            return
        }
        if (starting) return newToast("settings.restore_started")

        // close opened
        activeEdit.set({ items: [] })
        activeShow.set(null)
        activePage.set("show")
        if (get(activePopup) === "initialize") activePopup.set(null)

        newToast("settings.restore_finished")
    },
    [ToMain.RECENTLY_ADDED_FILES]: (data) => updateRecentlyAddedFiles(data.paths),
    [Main.MEDIA_TRACKS]: (data) => setMediaTracks(data),
    [ToMain.API_TRIGGER2]: (data) => triggerAction(data),
    [ToMain.PRESENTATION_STATE]: (data) => {
        // states of another launch generation never go live
        if (pptLaunch.onState(data)) presentationData.set(data)
    },
    // TOP BAR
    [Main.MAXIMIZED]: (data) => windowState.set({ ...windowState, maximized: data }),
    // MEDIA CACHE
    [ToMain.CAPTURE_CANVAS]: (data) => captureCanvas(data),
    [ToMain.LESSONS_DONE]: (data) => lessonsLoaded.set({ ...get(lessonsLoaded), [data.showId]: data.status }),
    [ToMain.IMAGES_TO_SHOW]: (data) => createImageShow(data),
    [ToMain.PDF_RENDER_OPEN]: (data, signal) => openPdfRenderJob(data, signal),
    [ToMain.PDF_RENDER_PAGE]: (data, signal) => renderPdfPage(data, signal),
    [ToMain.PDF_RENDER_CLOSE]: (data) => closePdfRenderJob(data),
    [ToMain.RTMP_STATUS]: (data) => rtmpStatus.update((a) => ({ ...a, [data.outputId]: data.destinations })),
    [ToMain.MEDIA_DOWNLOAD_PROGRESS]: (data) => {
        mediaDownloads.update((downloads) => {
            const newDownloads = new Map(downloads)
            const total = Math.max(1, data.total || 0)
            const progress = data.status === "complete" ? total : Math.min(data.progress || 0, total)
            if (data.status === "complete" || data.status === "error") {
                // Remove completed/errored downloads after a short delay
                setTimeout(() => {
                    mediaDownloads.update((d) => {
                        const updated = new Map(d)
                        updated.delete(data.url)
                        return updated
                    })
                }, 2000)
            }
            newDownloads.set(data.url, { progress, total, status: data.status, name: data.name })
            return newDownloads
        })
    },
    [ToMain.PDF_IMPORT_PROGRESS]: (data) => {
        pdfImports.update((imports) => {
            const updated = new Map(imports)
            const key = data.jobId || data.filePath
            const previous = updated.get(key) || updated.get(data.filePath)
            const controller = (data.jobId && pdfImportControllers.get(data.jobId)) || pdfImportControllers.get(data.filePath) || pdfImportControllers.get("powerpoint")
            if (key !== data.filePath && updated.get(data.filePath)?.cancelController === controller) updated.delete(data.filePath)

            updated.set(key, {
                ...previous,
                name: data.name,
                progress: data.progress,
                total: data.total,
                status: data.status,
                message: data.message,
                jobId: data.jobId,
                cancelController: data.status === "importing" ? controller : undefined,
                cancel: data.status === "importing" && controller ? () => controller.abort() : undefined
            })

            if (data.status === "complete" || data.status === "error") {
                const terminalJobId = data.jobId
                setTimeout(
                    () => {
                        pdfImports.update((current) => {
                            const cleaned = new Map(current)
                            if (cleaned.get(key)?.jobId === terminalJobId) cleaned.delete(key)
                            return cleaned
                        })
                    },
                    data.status === "error" ? 7000 : 3000
                )
            }

            return updated
        })
    },
    [ToMain.AUDIO_METADATA]: (data) => {
        audioData.update((a) => {
            a[data.filePath] = { metadata: data.metadata }
            return a
        })
    },

    // Companion dynamic value variables
    [ToMain.GET_DYNAMIC_VALUES]: (data) => {
        const variableData: { [key: string]: string } = {}
        data.forEach((key) => {
            variableData[key] = getDynamicValue(key).replaceAll("<br>", "\n")
        })

        // get "actual" variables
        Object.entries(get(variables)).forEach(([id, a]) => {
            if (!a.name) return
            let val = _getVariableValue(id)
            if (Array.isArray(val)) val = val[0]
            variableData[`variable_${getLabelId(a.name, false)}`] = val
        })

        // get timers
        Object.entries(get(timers)).forEach(([id, a]) => {
            if (!a.name) return
            const labelId = getLabelId(a.name, false)
            const currentTime = getCurrentTimerValue(a, { id }, new Date())
            const timeValue = `${currentTime < 0 ? "-" : ""}${joinTimeBig(typeof currentTime === "number" ? currentTime : 0)}`
            variableData[`timer_${labelId}`] = timeValue
            variableData[`timer_${labelId}_seconds`] = currentTime.toString()
            const activeTimer = get(activeTimers).find((timer) => timer.id === id)
            let status = "Stopped"
            if (activeTimer) {
                status = activeTimer.paused ? "Paused" : "Playing"
            }
            variableData[`timer_${labelId}_status`] = status
        })

        // timer status
        const anyActiveTimers = !!get(activeTimers).length
        const anyPlaying = get(activeTimers).find((a) => !a.paused)
        variableData.timer_status = anyPlaying ? "Playing" : anyActiveTimers ? "Paused" : "Stopped"

        return variableData
    },

    // CONNECTION
    // UNIFIED PROVIDER CALLBACKS
    [ToMain.PROVIDER_CONNECT]: (data) => {
        if (!data?.success) return

        providerConnections.update((c) => {
            c[data.providerId] = true
            return c
        })

        if (data.isFirstConnection) newToast("main.finished")

        if (data.providerId !== "churchApps") return
        setTimeout(() => {
            setupCloudSync(!data.isFirstConnection)
        }, 1000)
    },
    [ToMain.PROVIDER_PROJECTS]: async (data) => {
        if (!data.projects) return

        // CREATE CATEGORY
        createCategory(data.categoryName)

        const replaceIds: { [key: string]: string } = {}
        const allShows = keysToID(get(shows))
        const songOrigin = get(contentProviderData)[data.providerId]?.songOrigin
        const linkKey = data.providerId === "planningcenter" ? "pcoLink" : data.providerId === "churchApps" ? "chumsLink" : data.providerId === "amazinglife" ? "alLink" : ""
        const origin = data.providerId === "planningcenter" ? "pco" : data.providerId

        function updateExistingShow(showId: string) {
            shows.update((a) => {
                if (!a[showId]) return a // should always exist

                a[showId].origin = origin
                return a
            })

            // update showsCache directly in case it's not yet saved to a local file
            updateShowsCache((a) => {
                if (!a[showId]) return a

                // we should not set link when requesting to use local show, that way it will ask next time as well
                // if (!a[showId].quickAccess) a[showId].quickAccess = {}
                // if (linkKey) a[showId].quickAccess[linkKey] = originId

                a[showId].origin = origin
                return a
            })
        }

        // CREATE SHOWS
        const tempShows: { id: string; show: Show }[] = []
        for (const show of data.shows) {
            const id = show.id

            // if empty content and name is a scripture reference, generate slides from the active scripture
            const isEmptyContent = Object.keys(show.slides || {}).length === 0
            if (isEmptyContent) {
                const scriptureShow = await generateScriptureShowFromReference(show.name)
                if (scriptureShow) {
                    const originalId = show.id
                    const originalQuickAccess = show.quickAccess
                    Object.assign(show, scriptureShow)
                    show.id = originalId
                    if (originalQuickAccess) show.quickAccess = originalQuickAccess
                }
            }

            // first find any shows linked to the id
            const linkedShow = linkKey && allShows.find(({ quickAccess }) => quickAccess?.[linkKey] === id)
            if (linkedShow) {
                replaceIds[id] = linkedShow.id
                if (songOrigin === "local") continue

                // replace local show with provider song
                Object.values<Slide>(show.slides).forEach((slide) => {
                    if (slide.globalGroup || !slide.group) return

                    const globalGroup = getGlobalGroup(slide.group)
                    if (globalGroup) slide.globalGroup = globalGroup
                })

                // set modified to now, so it will update properly in history
                if (show.timestamps) show.timestamps.modified = Date.now()

                tempShows.push({ id: linkedShow.id, show: { ...show, origin, name: checkName(show.name, linkedShow.id) } })
                continue
            }

            // find existing show with same name and ask to replace
            const providerName = data.providerId === "planningcenter" ? "Planning Center" : data.providerId === "churchApps" ? "ChurchApps" : "the cloud"
            const showName = show?.name?.toLowerCase() || ""
            const existingShow = allShows.find(({ id: existingId, name }) => existingId !== id && name?.toLowerCase() === showName)
            // const existingShowHasContent = existingShow && (await loadShows([existingShow.id])) && getSlidesText(get(showsCache)[existingShow.id].slides)
            if (existingShow && songOrigin !== "online") {
                const useLocal = songOrigin === "local" || (await confirmCustom(`There is an existing show with the same name: ${existingShow.name}.<br><br>Would you like to use the local version instead of the one from ${providerName}?`))
                if (useLocal) {
                    replaceIds[id] = existingShow.id
                    updateExistingShow(existingShow.id)
                    continue
                }
            }

            if ((existingShow && songOrigin !== "local") || songOrigin === "online") {
                // set link so we will automatically update from the provider in the future
                if (!show.quickAccess) show.quickAccess = {}
                show.quickAccess[linkKey] = id
            }

            // download:

            // replace group names with existing global groups
            Object.values<Slide>(show.slides).forEach((slide) => {
                if (slide.globalGroup || !slide.group) return

                const globalGroup = getGlobalGroup(slide.group)
                if (globalGroup) slide.globalGroup = globalGroup
            })

            delete show.id
            tempShows.push({ id, show: { ...show, origin, name: checkName(show.name, id) } })
        }
        setTempShows(tempShows)

        function createProviderProject(providerId: ContentProviderId, projectBase: Project) {
            const templateId = get(contentProviderData)[providerId]?.projectTemplate || ""
            if (!templateId) return projectBase

            let templateItems = clone(get(projectTemplates)[templateId]?.shows || [])
            let pcoItems = clone(projectBase.shows || [])

            // project template first, then append the synced items (first to any placeholders, then to the end)
            templateItems = templateItems.map((item) => {
                if (item.type === "show_placeholder") {
                    const show = pcoItems.shift()
                    if (show) return show
                }

                return item
            })

            projectBase.shows = [...templateItems, ...pcoItems]
            return projectBase
        }

        data.projects.forEach((currentProject) => {
            // CREATE PROJECT FOLDER
            const folderId = currentProject.folderId
            if (folderId && (!get(folders)[folderId] || get(folders)[folderId].deleted)) {
                history({ id: "UPDATE", newData: { replace: { parent: "/", name: currentProject.folderName } }, oldData: { id: folderId }, location: { page: "show", id: "project_folder" } })
            }

            // CREATE PROJECT
            const projectBase: Project = {
                name: currentProject.name,
                created: currentProject.created,
                used: Date.now(), // show on top in last used list
                parent: folderId || "/",
                shows: currentProject.items || []
            }
            const project = createProviderProject(data.providerId, projectBase)

            // REPLACE IDS
            project.shows = project.shows.map((a) => ({ ...a, id: replaceIds[a.id] || a.id }))

            const projectId = currentProject.id
            history({ id: "UPDATE", newData: { data: project }, oldData: { id: projectId }, location: { page: "show", id: "project" } })
        })

        // open closest to today
        const nextProjectId = data.projects.sort((a, b) => a.scheduledTo - b.scheduledTo)[0]?.id
        if (nextProjectId) {
            activeProject.set(nextProjectId)
            projectView.set(false)
        }

        // store available PCO plans for Live timer setup
        if (data.providerId === "planningcenter" && data.pcoPlans?.length) {
            contentProviderData.update((a) => {
                if (!a.planningcenter) a.planningcenter = {}
                const existing = a.planningcenter.availablePlans || []
                a.planningcenter.availablePlans = [...existing.filter((e) => !data.pcoPlans!.some((i) => i.planId === e.planId)), ...data.pcoPlans!]
                return a
            })
        }
    },
    [ToMain.OPEN_FOLDER2]: (a) => {
        const receiveFOLDER = {
            MEDIA: () => addDrawerFolder(a, "media"), // menuClick
            AUDIO: () => addDrawerFolder(a, "audio") // menuClick
        }

        if (!receiveFOLDER[a.channel]) return
        receiveFOLDER[a.channel]()
    },
    [ToMain.IMPORT2]: (a) => {
        const mainData = a.data

        const receiveFilePathIMPORT = {
            // Media
            pdf: async () => {
                const paths = mainData as string[]
                if (pdfImportControllers.size) {
                    newToast("A file import is already in progress")
                    return
                }

                const controller = new AbortController()
                pdfImportControllers.set("pdf-manual", controller)
                try {
                    for (const path of paths) {
                        pdfImportControllers.set(path, controller)
                        try {
                            const result = await requestMainResult(Main.PDF_TO_IMAGE, { filePath: path }, { signal: controller.signal, timeoutMs: 30 * 60 * 1000 })
                            if (result.status === "timeout") showPdfImportError("The import timed out, so its final status is unknown. Check your show list before trying again.")
                            else if (result.status === "error") showPdfImportError(result.error.message)
                            else if (result.status === "success" && result.data && result.data.status !== "complete" && result.data.status !== "cancelled") showPdfImportError(result.data.message)
                        } finally {
                            if (pdfImportControllers.get(path) === controller) pdfImportControllers.delete(path)
                        }

                        if (controller.signal.aborted) break
                    }
                } finally {
                    for (const [key, activeController] of pdfImportControllers) {
                        if (activeController === controller) pdfImportControllers.delete(key)
                    }
                    pdfImports.update((imports) => {
                        const cleaned = new Map(imports)
                        for (const [key, progress] of cleaned) {
                            if (progress.cancelController === controller && progress.status === "importing") cleaned.delete(key)
                        }
                        return cleaned
                    })
                }

                // remove any PDFs with the same name from the Recommended project items list
                const importedNames = paths.map((p) => removeExtension(getFileName(p)).toLowerCase())
                recentFiles.update((a) => {
                    const toClear = a.all.filter((p) => getExtension(p) === "pdf" && importedNames.includes(removeExtension(getFileName(p)).toLowerCase()))
                    if (toClear.length) a.cleared = [...a.cleared, ...toClear]
                    return a
                })
                updateRecentlyAddedFiles()
            },
            powerkey: () => addToProject("ppt", mainData as string[])
        }
        if (mainData.find((dataValue) => typeof dataValue === "string")) {
            if (!receiveFilePathIMPORT[a.channel]) return
            receiveFilePathIMPORT[a.channel]()
            return
        }

        const data = mainData as { content: string; name?: string; extension?: string }[]

        const receiveIMPORT = {
            // FreeShow
            freeshow: () => importShow(data),
            freeshow_project: () => importProject(data),
            freeshow_template: () => importTemplate(data),
            freeshow_theme: () => importSpecific(data, themes),
            freeshow_action: () => importAction(data),
            freeshow_stage: () => importStage(data),
            // Text
            txt: () => convertTexts(data),
            chordpro: () => convertChordPro(data),
            csv: () => convertCSV(data),
            powerpoint: () => convertPowerpoint(data),
            word: () => convertTexts(data),
            // Other programs
            propresenter: () => convertProPresenter(data as { content: any; name: string; extension: string }[]),
            easyworship: () => convertEasyWorship(data),
            videopsalm: () => convertVideopsalm(data),
            openlp: () => convertOpenLP(data),
            opensong: () => convertOpenSong(data),
            mediashout: () => convertMediaShout(data),
            quelea: () => convertQuelea(data),
            softprojector: () => convertSoftProjector(data),
            songbeamer: () => convertSongbeamerFiles(a.custom),
            easyslides: () => convertEasyslides(data),
            verseview: () => convertVerseVIEW(data),
            // Media
            lessons: () => convertLessonsPresentation(data),
            // Other
            calendar: () => convertCalendar(data),
            // Bibles
            BIBLE: () => importBibles(data)
        }

        if (!receiveIMPORT[a.channel]) return
        receiveIMPORT[a.channel]()
    },
    // Timecode
    [Main.TIMECODE_VALUE]: (data) => updateTimelineTime(data!),
    [Main.TIMECODE_STATUS]: (data) => updateTimelineStatus(data!),
    [Main.TIMECODE_AUDIO_DATA]: (data) => processTimecodeFrame(data!)
}
