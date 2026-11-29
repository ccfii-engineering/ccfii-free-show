<script lang="ts">
    import { onDestroy, onMount } from "svelte"
    import { Main } from "../../../../types/IPC/Main"
    import { type ShowRef } from "../../../../types/Projects"
    import { isKeynote, KEYNOTE_UNSUPPORTED } from "../../../../common/presentation/keynote"
    import { requestMain } from "../../../IPC/main"
    import { activePopup, activeShow, alertMessage, os, outLocked, outputs, presentationApps, presentationData, special } from "../../../stores"
    import { translateText } from "../../../utils/language"
    import Icon from "../../helpers/Icon.svelte"
    import { getFileName, removeExtension } from "../../helpers/media"
    import { getOutputContent } from "../../helpers/output"
    import T from "../../helpers/T.svelte"
    import Button from "../../inputs/Button.svelte"
    import Dropdown from "../../inputs/Dropdown.svelte"
    import Center from "../../system/Center.svelte"
    import { cancelPptBootingUnless } from "./pptLaunch"
    import { pptLaunch, pptLaunchPhase } from "./pptLaunchInstance"
    import { findPptOutput } from "./pptOutputs"
    import ScreenCapture from "./ScreenCapture.svelte"

    export let show: ShowRef

    // WIP use savedScreen = $projects[$activeProject || ""].shows.find((a) => a.id === path)?.data?.screenName to determine if it is active or not

    onMount(() => {
        requestMain(Main.SLIDESHOW_GET_APPS, undefined, (a) => presentationApps.set(a || []))
    })

    // the launch itself (boot, going live, first output frame) is handled by pptLaunch
    $: opening = $pptLaunchPhase === "booting" && pptLaunch.path() === show.id
    let retry = false
    function newPresentation() {
        if ($outLocked) return

        retry = false

        const program = $special.presentationApp || "PowerPoint"
        if (isKeynote(program, show.id)) {
            alertMessage.set(KEYNOTE_UNSUPPORTED)
            activePopup.set("alert")
            return
        }
        pptLaunch.launch(show.id, program, show.name || removeExtension(getFileName(show.id)))

        setTimeout(() => (opening ? (retry = true) : ""), 8000)
    }

    function keydown(e: KeyboardEvent) {
        if ($outLocked || !$presentationApps?.length) return

        if (e.key === " ") {
            e.preventDefault()
            // when the deck is on output, the output shortcuts step it (single path)
            if (outSlide?.id !== show.id && !opening) newPresentation()
        }
    }

    // the output that really shows this deck (it can be the second output only)
    $: outSlide = findPptOutput($outputs, show.id)?.slide || getOutputContent("", $outputs)

    onDestroy(() => {
        // a deck that is on air keeps running when another project item is selected: it stops through Clear, a replacement on its
        // output, or its own end. Only a launch that is still booting is cancelled.
        if ($activeShow?.type !== "ppt") cancelPptBootingUnless("")
    })

    // switching to another deck ends a launch that is not on air yet
    $: if (show.id) {
        retry = false
        cancelPptBootingUnless(show.id)
    }

    function restartPresentation() {
        presentationData.set({})
        newPresentation()
    }
</script>

<svelte:window on:keydown={keydown} />

{#if $presentationApps === null}
    <Center faded><T id="remote.loading" /></Center>
{:else if !$presentationApps.length}
    <Center>
        <T id="presentation_control.unsupported" />
        {$os.platform || "this OS"}.
        <br />
        <T id="presentation_control.unsupported_tip" />
    </Center>
{:else if outSlide?.id === show.id}
    <div class="fill">
        <ScreenCapture path={show.id} />
    </div>

    {#if $presentationData?.id === show.id && $presentationData?.stat?.slides}
        <div class="info">
            <Button on:click={restartPresentation} title={translateText("presentation_control.restart")}>
                <Icon id="refresh" />
            </Button>
            <p style="white-space: normal;overflow: auto;padding: 3px 8px;">
                <b>{$presentationData.info?.titles?.[$presentationData.stat?.position - 1] || ""}</b>
                <span style="padding-inline-start: 10px;">{$presentationData.info?.notes?.[$presentationData.stat?.position - 1] || ""}</span>
            </p>
        </div>
    {/if}
{:else if opening}
    <Center>
        <p><T id="presentation_control.opening" /></p>
        {#if retry}
            <br />
            <T id="presentation_control.retry" />
            <Button on:click={newPresentation} style="margin-top: 8px;"><T id="presentation_control.try_again" /></Button>
        {/if}
    </Center>
{:else}
    <div style="display: flex;flex-direction: column;height: 100%;">
        <Dropdown
            options={$presentationApps.map((id) => ({ name: id }))}
            value={$special.presentationApp || "PowerPoint"}
            on:click={(e) => {
                special.update((a) => {
                    a.presentationApp = e.detail?.name
                    return a
                })
            }}
        />

        <div class="fill">
            <Button on:click={newPresentation} style="font-size: 4em;width: 100%;" center>
                <Icon id="play" size={6} right />
                <T id="presentation_control.start" />
            </Button>
        </div>
    </div>
{/if}

<style>
    .fill {
        position: relative;
        height: 100%;

        display: flex;
        /* align-items: center; */
    }

    .info {
        width: 100%;
        max-height: 60%;
        background-color: var(--primary-darkest);

        display: flex;
    }
</style>
