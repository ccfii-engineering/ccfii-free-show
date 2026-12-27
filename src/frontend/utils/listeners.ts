import { get } from "svelte/store"
import { OUTPUT, REMOTE, STAGE } from "../../types/Channels"
import { midiInListen } from "../components/actions/midi"
import { loadShows } from "../components/helpers/setShow"
import { getShowCacheId, updateCachedShow, updateCachedShows, updateShowsList } from "../components/helpers/show"
import { $, actions, actionTags, activeProject, activeScripture, activeShow, activeTimers, audioChannelsData, audioData, cachedShowsData, driveKeys, events, folders, groups, openedFolders, outputs, outputSlideCache, overlayCategories, overlays, presentationData, projects, refreshSlideThumbnails, remotePassword, runningActions, scriptures, shows, showsCache, special, stageShows, styles, templateCategories, templates, timeFormat, timers, triggers, variables, variableTags, volume } from "../stores"
import { hasNewerUpdate } from "./common"
import { driveConnect } from "./drive"
import { convertBackgrounds, getOutputStyleTemplateId } from "./remoteTalk"
import { sendPptImages, sendPptStateToAuthorized } from "./pptBroadcast"
import { send } from "./request"
import { arrayToObject, eachConnection, filterObjectArray, sendData, timedout } from "./sendData"

export function storeSubscriber() {
    // Policy edits invalidate previously granted credentials and subscriptions.
    remotePassword.subscribe(() => window.api.send(REMOTE, { channel: "INTERNET_RESET" }))
    stageShows.subscribe(() => window.api.send(STAGE, { channel: "INTERNET_RESET" }))
    let outputSources = ""
    outputs.subscribe((value) => {
        const next = JSON.stringify(Object.entries(value).map(([id, output]) => [id, output.enabled, output.name, output.stageOutput]))
        if (outputSources !== next) window.api.send(STAGE, { channel: "INTERNET_RESET" })
        outputSources = next
    })

    shows.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_SHOWS", 200)) return

        // sendData(REMOTE, { channel: "SHOWS", data })

        // temporary cache shows data
        updateShowsList(data)

        // dynamic values // this causes performance issues
        // send(OUTPUT, ["SHOWS_DATA"], data)
    })

    showsCache.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_SHOWSCACHE")) return // TIMELINE style updates everytime unless set to 20ms

        if (await hasNewerUpdate("LISTENER_SHOWSCACHE_LONGER", 50)) return

        // STAGE
        // sendData(STAGE, { channel: "SLIDES" })
        sendData(STAGE, { channel: "SHOW_DATA" })

        // REMOTE

        // sendData(REMOTE, { channel: "SHOWS", data: get(shows) })

        // WIP convertBackgrounds is triggered many times...

        // TODO: ?
        // send(REMOTE, ["SHOW"], data )
        timedout(REMOTE, { channel: "SHOW", data }, () =>
            eachConnection(REMOTE, "SHOW", async (connection) => {
                return connection.active ? await convertBackgrounds({ ...data[connection.active], id: connection.active }) : null
            })
        )
        // TODO: this, timedout +++
        // this is just for updating output slide pos I guess
        // sendData(REMOTE, { channel: "OUT" })

        // cache shows data for faster show loading (if it's less than 100)
        if (Object.keys(data).length < 100) updateCachedShows(data)
    })

    templates.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_TEMPLATES", 50)) return

        send(REMOTE, ["TEMPLATES"], data)

        // set all loaded shows to false, so show style can be updated from template again
        cachedShowsData.update((a) => {
            Object.keys(a).forEach((id) => {
                const customId = getShowCacheId(id, get(showsCache)[id])
                if (!a[customId]?.template) return
                a[customId].template.slidesUpdated = false
            })

            return a
        })
        // Object.keys(get(cachedShowsData)).forEach(id => {
        //     if (get(showsCache)[id]?.settings?.template === id) // set false
        // });
    })
    // the output style template overrides what is shown on screen: the Remote warns about it before a template tap
    const sendOutputStyleTemplate = async () => {
        if (await hasNewerUpdate("LISTENER_OUTPUT_STYLE_TEMPLATE", 50)) return

        send(REMOTE, ["OUTPUT_STYLE_TEMPLATE"], getOutputStyleTemplateId())
    }
    // notes are slide content: only connections that passed the password or layout check get them, and a Stage layout only
    // when it follows the output the deck is on, so a moved deck or an edited layout sends again
    const sendPptState = async () => {
        if (await hasNewerUpdate("LISTENER_PPT_STATE", 50)) return
        sendPptStateToAuthorized()
        void sendPptImages()
    }
    presentationData.subscribe(sendPptState)
    stageShows.subscribe(sendPptState)
    outputs.subscribe(sendPptState)
    outputs.subscribe(sendOutputStyleTemplate)
    styles.subscribe(sendOutputStyleTemplate)
    special.subscribe(sendOutputStyleTemplate)
    templateCategories.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_TEMPLATE_CATEGORIES", 50)) return

        send(REMOTE, ["TEMPLATE_CATEGORIES"], data)
    })
    overlays.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_OVERLAYS", 50)) return

        send(REMOTE, ["OVERLAYS"], data)
    })
    overlayCategories.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_OVERLAY_CATEGORIES", 50)) return

        send(REMOTE, ["OVERLAY_CATEGORIES"], data)
    })

    events.subscribe((data) => {
        // STAGE
        // WIP all stage listeners should not send to all stages, just the connected ids
        send(STAGE, ["EVENTS"], data)
    })
    scriptures.subscribe((data) => {
        send(REMOTE, ["SCRIPTURE"], data)
    })
    activeScripture.subscribe(async (data) => {
        // Debounce and filter ACTIVE_SCRIPTURE to avoid sending partial states (book-only/chapter-only)
        if (await hasNewerUpdate("LISTENER_ACTIVE_SCRIPTURE", 120)) return

        const source: any = (data && ((data as any).api || (data as any).bible)) || data || {}
        const hasBook = source.bookId !== undefined && source.bookId !== null
        const hasChapter = source.chapterId !== undefined && source.chapterId !== null
        const hasVerses = Array.isArray(source.activeVerses) && source.activeVerses.length > 0
        if (hasBook && hasChapter && hasVerses) send(REMOTE, ["ACTIVE_SCRIPTURE"], data)
    })

    outputs.subscribe(async (data) => {
        // wait in case multiple slide layers get activated right after each other - to reduce the amount of updates
        if (await hasNewerUpdate("LISTENER_OUTPUTS", 1)) return

        // used for stage mirror data
        send(OUTPUT, ["ALL_OUTPUTS"], data)

        // let it update properly
        setTimeout(() => {
            sendData(REMOTE, { channel: "OUT" })
            sendData(REMOTE, { channel: "OUT_DATA" })
        })

        // STAGE
        sendData(STAGE, { channel: "OUT" })
        // sendData(STAGE, { channel: "SLIDES" }, true)
        // send(STAGE, ["OUTPUTS"], data)
        // sendBackgroundToStage(a)
    })
    stageShows.subscribe(async (data) => {
        if (await hasNewerUpdate("LISTENER_STAGE", 50)) return

        // STAGE
        data = arrayToObject(filterObjectArray(data, ["disabled", "name", "settings", "items"]).filter((a: any) => a.disabled === false))
        timedout(STAGE, { channel: "LAYOUT", data }, () =>
            eachConnection(STAGE, "LAYOUT", (connection) => {
                if (!connection.active) return

                const currentData = data[connection.active]
                if (!currentData) return

                if (!currentData.settings.resolution?.width) currentData.settings.resolution = { width: 1920, height: 1080 }
                return currentData
            })
        )
    })

    outputSlideCache.subscribe(async (a) => {
        if (await hasNewerUpdate("LISTENER_SLIDE_CACHE", 50)) return

        send(STAGE, ["OUT_SLIDE_CACHE"], a)
    })

    timers.subscribe((data) => {
        // STAGE
        send(STAGE, ["TIMERS"], data)

        // REMOTE
        send(REMOTE, ["TIMERS"], data)
    })
    activeTimers.subscribe((data) => {
        // REMOTE
        send(REMOTE, ["ACTIVE_TIMERS"], data)
    })
    variables.subscribe((data) => {
        // STAGE
        send(STAGE, ["VARIABLES"], data)

        // REMOTE
        send(REMOTE, ["VARIABLES"], data)
    })
    variableTags.subscribe((data) => {
        // REMOTE
        send(REMOTE, ["VARIABLE_TAGS"], data)
    })

    timeFormat.subscribe((a) => {
        // STAGE
        send(STAGE, ["DATA"], { timeFormat: a })
    })

    projects.subscribe(() => {
        sendData(REMOTE, { channel: "PROJECTS" }, true)
    })
    folders.subscribe((data) => {
        send(REMOTE, ["FOLDERS"], { folders: data, opened: get(openedFolders) })
    })
    activeProject.subscribe((a) => {
        send(REMOTE, ["PROJECT"], a)
    })
    audioData.subscribe((a) => {
        send(OUTPUT, ["AUDIO_DATA"], a)
    })

    //

    actions.subscribe((data) => {
        midiInListen()

        // REMOTE
        send(REMOTE, ["ACTIONS"], data)
    })
    actionTags.subscribe((data) => {
        // REMOTE
        send(REMOTE, ["ACTION_TAGS"], data)
    })
    triggers.subscribe((data) => {
        // REMOTE
        send(REMOTE, ["TRIGGERS"], data)
    })
    runningActions.subscribe((data) => {
        // REMOTE
        send(REMOTE, ["RUNNING_ACTIONS"], data)
    })

    activeShow.subscribe((data) => {
        if (!data?.id) return
        const type = data?.type || "show"
        if (type !== "show") return

        // load new show on show change
        loadShows([data.id])

        const show = get(showsCache)[data.id]
        cachedShowsData.update((a) => {
            const customId = getShowCacheId(data.id, show)
            a[customId] = updateCachedShow(data.id, show)
            return a
        })
    })

    groups.subscribe(() => {
        // TODO: only update groups, not all the other values
        updateCachedShows(get(showsCache))
    })

    driveKeys.subscribe(driveConnect)

    refreshSlideThumbnails.subscribe(() => {
        setTimeout(() => {
            refreshSlideThumbnails.set(false)
        })
    })
}

const initalOutputData = {
    LANGUAGE: "language",

    STYLES: "styles",
    TRANSITION: "transitionData",
    SHOWS: "showsCache",
    CATEGORIES: "categories",

    TEMPLATES: "templates",
    OVERLAYS: "overlays",
    EVENTS: "events",
    GROUPS: "groups",

    DRAW: { data: "draw" },
    DRAW_TOOL: { data: "drawTool" },
    DRAW_SETTINGS: "drawSettings",

    VISUALIZER_DATA: "visualizerData",
    MEDIA: "media",
    EFFECTS: "effects",
    TIMERS: "timers",
    VARIABLES: "variables",
    TIME_FORMAT: "timeFormat",

    SPECIAL: "special",

    SLIDE_TIMELINE_SPEED_MULTIPLIER: "slideTimelineSpeedMultiplier",

    PLAYER_VIDEOS: "playerVideos",
    STAGE: "stageShows",

    // for dynamic values
    PROJECTS: "projects",
    ACTIVE_PROJECT: "activeProject",
    SHOWS_DATA: "shows",
    CUSTOM_METADATA: "customMetadata",
    CUSTOM_CREDITS: "customMessageCredits",

    // received by Output
    VOLUME: "volume"
}

export function sendInitialOutputData(targetId: string) {
    if (!targetId) return
    Object.keys(initalOutputData).forEach((KEY) => {
        const storeKey = initalOutputData[KEY]

        let storeData: any
        if (storeKey.data) storeData = { data: get($[storeKey.data]) }
        else storeData = get($[storeKey])
        if (storeData === undefined) storeData = {}

        window.api.send(OUTPUT, { channel: KEY, data: storeData, id: targetId })
    })

    window.api.send(OUTPUT, { channel: "OUTPUTS", data: get(outputs), id: targetId })
    window.api.send(OUTPUT, { channel: "ALL_OUTPUTS", data: get(outputs), id: targetId })
}
