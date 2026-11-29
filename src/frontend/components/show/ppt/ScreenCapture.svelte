<script lang="ts">
    import { Main } from "../../../../types/IPC/Main"
    import { requestMain } from "../../../IPC/main"
    import { updateOutputs } from "../../../outputState/outputs.svelte"
    import { activeProject, outLocked, outputs, presentationData, projects, special } from "../../../stores"
    import { triggerClickOnEnterSpace } from "../../../utils/clickable"
    import { getFileName } from "../../helpers/media"
    import T from "../../helpers/T.svelte"
    import Window from "../../output/Window.svelte"
    import Center from "../../system/Center.svelte"
    import { copyBaseName } from "../../../../common/presentation/copyName"
    import { pptChoosing, pptLaunch } from "./pptLaunchInstance"
    import { pptScreenTargets } from "./pptOutputs"
    import { findSlideshowWindows, isSavedWindowAllowed, orderForChooser } from "./windowMatch"

    export let path = ""

    // get window

    let findWindowTimeout: NodeJS.Timeout | null = null
    // look again when the slideshow (re)starts, the window is new then
    $: live = $presentationData?.id === path
    $: if (path) requestWindows(live)
    function requestWindows(isLive: boolean) {
        if (findWindowTimeout) clearTimeout(findWindowTimeout)
        // give time for presentation window to start
        // this is needed if the window is being opened thile the presentation mode has already been active
        findWindowTimeout = setTimeout(
            () => requestMain(Main.GET_WINDOWS, undefined, receiveWindows),
            isLive ? 1800 : 0 // 800 should be enough if the window is opened, but it might be closed
        )
    }

    let chooseWindow: any[] = []
    let chosenWindow: any = null

    // every window and the likely ones, for the chooser
    let pickCount = 0
    let allWindows: any[] = []
    let likelyWindows: any[] = []

    function receiveWindows(a: any) {
        chosenWindow = null
        allWindows = a || []

        let fileName = getFileName(path)
        let appName = ($special.presentationApp || "PowerPoint").split(" ")[0]
        // every launch plays its own copy: only a window that names this launch's copy is picked on its own
        const copyBase = copyBaseName(fileName, pptLaunch.token())

        // a saved window must still not be a browser or the editor window, and must still exist
        let savedScreen = $projects[$activeProject || ""]?.shows?.find((a) => a.id === path)?.data?.screenName
        if (savedScreen && isSavedWindowAllowed(savedScreen, fileName, appName, copyBase)) {
            let window = allWindows.find((a) => a.name === savedScreen)
            if (window) {
                selectWindow(window)
                return
            }
        }

        const { match, choices } = findSlideshowWindows(allWindows, fileName, appName, copyBase)
        likelyWindows = choices

        if (match.length === 1) {
            selectWindow(match[0])
        } else if (match.length > 1) {
            chooseWindow = match
        } else {
            // nothing safe to pick on its own: offer the possible windows and keep looking
            chooseWindow = choices

            if (findWindowTimeout) clearTimeout(findWindowTimeout)
            if (!chosenWindow) {
                findWindowTimeout = setTimeout(() => {
                    requestMain(Main.GET_WINDOWS, undefined, receiveWindows)
                }, 800)
            }
        }
    }

    function selectWindow(screenData: any, save = false) {
        if (findWindowTimeout) clearTimeout(findWindowTimeout)

        chosenWindow = screenData
        if (save) {
            // choosing a window again, even the same one, opens the capture again and waits for its frame again
            pickCount++
            pptChoosing.set(false)
            pptLaunch.retryFrames()
        }

        // save chosen screen in project item
        if (save) {
            projects.update((a) => {
                let projectIndex = a[$activeProject || ""]?.shows?.findIndex((a) => a.id === path) ?? -1
                if (projectIndex < 0) return a

                a[$activeProject!].shows[projectIndex].data = { screenName: chosenWindow.name }
                return a
            })
        }

        // every output that shows this launch's deck, never a locked one or one with another slide
        const outputIds = pptScreenTargets($outputs, path, pptLaunch.token(), $outLocked)
        if (!outputIds.length) return
        updateOutputs((a) => {
            outputIds.forEach((id) => {
                const slide = a[id]?.out?.slide
                if (slide?.type !== "ppt") return
                // the epoch makes the output open a new capture: per launch for a window found on its own, per pick for the operator's choice
                slide.screen = { id: chosenWindow.id, name: chosenWindow.name, epoch: save ? `pick${pickCount}-${Date.now()}` : slide.launchToken || "" }
            })
            return a
        })
    }
</script>

{#if $pptChoosing && allWindows.length}
    <!-- no frame arrived in time: pick the window, whatever was selected on its own -->
    <div style="display: flex;flex-direction: column;width: 100%;height: 100%;">
        <p style="padding: 0 10px;"><T id="presentation_control.choose_window" />:</p>
        <div class="choose">
            {#each orderForChooser(allWindows, likelyWindows).slice(0, 12) as screen (screen.id)}
                <div class="screen" role="button" tabindex="0" on:click={() => selectWindow(screen, true)} on:keydown={triggerClickOnEnterSpace}>
                    <Window id={screen.id} class="media" style="width: 100%;height: 100%;pointer-events: none;position: absolute;" />
                    <p data-title={screen.name}>{screen.id === chosenWindow?.id ? "\u2713 " : ""}{screen.name}</p>
                </div>
            {/each}
        </div>
    </div>
{:else if chosenWindow}
    <!-- WIP save a snapshot of the first slide to preview? -->
    {#key pickCount}
        <Window id={chosenWindow.id} class="media" style="width: 100%;height: 100%;pointer-events: none;position: absolute;" />
    {/key}
{:else if chooseWindow.length}
    <div style="display: flex;flex-direction: column;width: 100%;height: 100%;">
        <p style="padding: 0 10px;"><T id="presentation_control.choose_window" />:</p>
        <div class="choose">
            {#each chooseWindow as screen}
                <div class="screen" role="button" tabindex="0" on:click={() => selectWindow(screen, true)} on:keydown={triggerClickOnEnterSpace}>
                    <Window id={screen.id} class="media" style="width: 100%;height: 100%;pointer-events: none;position: absolute;" />
                    <p data-title={screen.name}>{screen.name}</p>
                </div>
            {/each}
        </div>
    </div>
{:else}
    <Center faded><T id="remote.loading" /></Center>
{/if}

<style>
    .choose {
        width: 100%;
        height: 100%;

        display: flex;
        flex-wrap: wrap;
    }

    .screen {
        min-width: 200px;
        min-height: 120px;
        position: relative;
        display: flex;
        flex-direction: column;
        flex: 1;

        cursor: pointer;
        transition: 0.3s filter;
    }

    .screen p {
        position: absolute;
        bottom: 10px;

        width: 100%;
        padding: 0 4px;
        text-align: center;

        background-color: var(--primary-darker);
    }

    .screen:hover {
        filter: brightness(0.8);
    }
    .screen:focus {
        outline: 2px solid var(--secondary);
        outline-offset: 2px;
    }
</style>
