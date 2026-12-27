<script lang="ts">
    import { internet } from "../../common/util/internet"
    import { previewColor } from "../../common/util/previewStyle"
    import { stageAlign, stageBox, stageClock } from "../util/stagePresentation"
    import { onDestroy } from "svelte"
    import type { StageLayout } from "../../../types/Stage"
    import Center from "../../common/components/Center.svelte"
    import Icon from "../../common/components/Icon.svelte"
    import autosize, { MAX_FONT_SIZE } from "../../common/util/autosize"
    import { keysToID, sortByName } from "../../common/util/helpers"
    import { getStyles, scaleStylePx } from "../../common/util/style"
    import Clock from "../items/Clock.svelte"
    import PptText from "../items/PptText.svelte"
    import SlideNotes from "../items/SlideNotes.svelte"
    import SlideProgress from "../items/SlideProgress.svelte"
    import SlideText from "../items/SlideText.svelte"
    import VideoTime from "../items/VideoTime.svelte"
    import { labelHasRoomAbove } from "../util/itemHelpers"
    import { activeTimers, background, output, outputSlideCache, pptState, progressData, stream, timers, variables } from "../util/stores"
    import MediaOutput from "./MediaOutput.svelte"
    import PreviewCanvas from "./PreviewCanvas.svelte"
    import Textbox from "./Textbox.svelte"
    import Timer from "./Timer.svelte"
    import Variable from "./Variable.svelte"

    export let stageLayout: StageLayout
    export let id: string
    export let item: any // Item | StageItem

    $: currentOutput = $output
    $: currentSlide = currentOutput?.out?.slide || (slideOffset !== 0 ? $outputSlideCache[currentOutput?.id || ""] || null : null)

    $: currentBackground = $background

    // live PowerPoint/Keynote controller deck on this output
    $: ppt = currentSlide?.type === "ppt" && $pptState?.id === currentSlide.id ? $pptState : null

    // timer
    let today = new Date()
    const todayInterval = setInterval(() => (today = new Date()), 1000)
    onDestroy(() => clearInterval(todayInterval))

    const resolution = { width: window.innerWidth, height: window.innerHeight }
    const { boxStyle, values: itemStyles, bounds: newSizes } = stageBox(item.style, resolution)
    // everything except the item's box scales with the window (the box uses the separate x/y ratios below)
    const SCALE_SKIP = ["top", "left", "width", "height"]
    $: baseFontSize = Number(itemStyles?.["font-size"] || 0) || 100 // item.autoFontSize ||
    $: fontSize = baseFontSize * scale

    $: style = item.auto ? removeFontSize(boxStyle) : boxStyle
    function removeFontSize(style: string) {
        let fontSizeIndex = style.indexOf("font-size")
        if (fontSizeIndex < 0) return style

        return style.slice(0, fontSizeIndex) + style.slice(style.indexOf(";", fontSizeIndex) + 1)
    }

    // stretch the 1920x1080 layout to the window (Slide.svelte remounts this component when the window is resized)
    const widthRatio = resolution.width / 1920 || 1
    const heightRatio = resolution.height / 1080 || 1
    const scale = Math.min(widthRatio, heightRatio) // uniform scale for fonts, strokes, paddings, ...

    // labels scale with the layout and move inside the item when there is no room above it
    const labelFontSize = Math.max(14, Math.round(42 * scale))
    const labelHeight = (labelFontSize * 1.25 + 3 * scale) / heightRatio
    $: labelInside = !labelHasRoomAbove(stageLayout, id, labelHeight)

    let alignElem: HTMLElement | undefined
    let size = 100
    $: if (alignElem && (item || $progressData)) size = autosize(alignElem, { type: "growToFit", textQuery: ".autoFontSize", maxFontSize: MAX_FONT_SIZE * scale })
    $: autoSize = baseFontSize !== 100 ? Math.max(fontSize, size) : size

    $: slideOffset = item.type ? Number(item.slideOffset || 0) : id.includes("next") ? 1 : 0

    $: isDisabledVariable = id.includes("variables") && $variables[id.split("#")[1]]?.enabled === false

    // request video time
    let videoTime: number = 0
    // $: if (id.includes("video")) requestVideoData()
    // let interval: any = null
    // function requestVideoData() {
    //     if (interval) return
    //     // USE API ?!?
    //     interval = setInterval(() => send("REQUEST_VIDEO_DATA"), 1000)
    //     // interval = setInterval(() => socket.emit("STAGE", { id: socketId, channel: "REQUEST_VIDEO_DATA" }), 1000)
    // }
    // onDestroy(() => {
    //     if (interval) clearInterval(interval)
    // })

    let firstTimerId: string = ""
    $: if (item.type === "timer" || id.includes("first_active_timer")) {
        firstTimerId = $activeTimers[0]?.id
        if (!firstTimerId) firstTimerId = sortByName(keysToID($timers)).find((timer) => timer.type !== "counter")?.id || ""
    }

    let itemStyle: string = ""
    let textStyle: string = ""
    $: if (style) updateStyles()
    function updateStyles() {
        const styles = getStyles(style)
        const textStyleKeys = ["line-height", "text-decoration"]
        // For slide_text items with autosize, exclude font-size from container style
        // to prevent CSS inheritance of 800px (MAX_FONT_SIZE) before autosize computes correct value
        const isSlideTextWithAutosize = item?.type === "slide_text" && (item?.auto !== false || (item?.textFit && item?.textFit !== "none"))

        itemStyle = ""
        textStyle = ""

        Object.entries(styles).forEach(([key, value]) => {
            const scaled = scaleStylePx(value, SCALE_SKIP.includes(key) ? 1 : scale)
            if (textStyleKeys.includes(key)) textStyle += `${key}: ${scaled};`
            else if (key === "font-size" && isSlideTextWithAutosize) {
                // Skip font-size for autosize items - let Textbox's autosize compute it
            } else itemStyle += `${key}: ${scaled};`
        })
    }

    // fixed letter width
    $: fixedWidth = item?.type === "timer" || item?.type === "clock" ? "font-feature-settings: 'tnum' 1;" : ""
</script>

<!-- style + (id.includes("current_output") ? "" : newSizes) -->
<!-- {show.settings.autoStretch === false ? '' : newSizes} -->
<div class="item" class:border={stageLayout?.settings.labels} class:labelInside={stageLayout?.settings.labels && labelInside} class:isDisabledVariable style="{itemStyle}{id.includes('slide') && !id.includes('tracker') ? '' : textStyle}{newSizes}--labelColor: {previewColor(stageLayout?.settings?.labelColor || '') || '#d0a853'};--labelHeight: {Math.ceil(labelFontSize * 1.25)}px;--scale: {scale};{fixedWidth}">
    {#if stageLayout?.settings.labels}
        <div class="label" class:internet class:inside={labelInside} style="font-size: {labelFontSize}px;">{item.label || ""}</div>
    {/if}

    <div bind:this={alignElem} class="align" class:internet style="--align: {stageAlign(item.align, 'align-items')};--text-align: {stageAlign(item.alignX, 'text-align')};{item.type !== 'slide_text' || item.keepStyle ? 'height: 100%;' : ''}">
        <span style="pointer-events: none;width: 100%;height: 100%;">
            {#if item.type === "current_output" || id.includes("current_output")}
                <!-- width gets squished when resized -->
                {@const source = item.currentOutput?.source || currentOutput?.id || stageLayout?.settings?.output}
                <PreviewCanvas outputId={internet ? source : undefined} capture={$stream[internet ? source : id.includes("_alpha") ? "alpha" : "default"]} />
            {:else if item.type === "slide_text" || id.includes("slide")}
                {@const slideBackground = slideOffset === 0 ? currentBackground : slideOffset === 1 ? currentBackground.next : null}

                {#if (item.type ? item.includeMedia : !id.includes("_text")) && slideBackground?.path}
                    <MediaOutput path={slideBackground.path} mediaStyle={slideBackground.mediaStyle} />
                {/if}

                {#if ppt}
                    {#if slideOffset === 0}
                        <PptText text={ppt.title} autoSize={item.auto !== false ? autoSize : fontSize} />
                    {/if}
                {:else if currentSlide}
                    {#key item || currentSlide}
                        <!-- autoStage={show.settings.autoStretch !== false} -->
                        <SlideText {currentSlide} {slideOffset} stageItem={item} show={stageLayout} {resolution} chords={typeof item.chords === "boolean" ? item.chords : item.chords?.enabled} autoSize={item.auto !== false} {fontSize} autoStage {textStyle} style={item.type ? item.keepStyle : false} />
                    {/key}
                {/if}
            {:else if item.type === "slide_notes" || id.includes("notes")}
                {#if ppt}
                    {#if slideOffset === 0}
                        <PptText text={ppt.notes} autoSize={item.auto !== false ? autoSize : fontSize} />
                    {/if}
                {:else}
                    <SlideNotes {currentSlide} {slideOffset} autoSize={item.auto !== false ? autoSize : fontSize} />
                {/if}
            {:else if item.type === "text"}
                <Textbox {item} showId={id} autoSize={item.auto === true} {fontSize} />
                <!-- STAGE VV -->
            {:else if item.type === "slide_tracker" || id.includes("slide_tracker")}
                <SlideProgress tracker={item.tracker || {}} {ppt} autoSize={item.auto !== false ? autoSize : fontSize} />
            {:else if item.type === "clock" || id.includes("clock")}
                <Clock autoSize={item.auto !== false ? autoSize : fontSize} {...stageClock(item.clock)} />
            {:else if item.type === "timer"}
                <Timer {item} id={item.timer?.id || item.timerId || firstTimerId || ""} {today} style={item.auto === false ? "" : `font-size: ${item.auto !== false ? autoSize : fontSize}px;`} />
            {:else if item.type === "media" || item.type === "camera"}
                <Center faded>
                    <Icon id="noImage" size={8} white />
                </Center>
            {:else if item.type}
                <!-- probably unused -->
                <Textbox {item} showId={id} fontSize={item.auto !== false ? autoSize : fontSize} />
                <!-- <SlideItems item={stageItemToItem(item)} ref={{ type: "stage", id }} fontSize={item.auto !== false ? autoSize : fontSize} /> -->
            {:else}
                <!-- OLD CODE -->
                <div>
                    {#if id.includes("video")}
                        <VideoTime {videoTime} autoSize={item.auto !== false ? autoSize : fontSize} />
                    {:else if id.includes("first_active_timer")}
                        <Timer {item} id={firstTimerId} {today} style="font-size: {item.auto !== false ? autoSize : fontSize}px;" />
                    {:else if id.includes("timers")}
                        {#if $timers[id.split("#")[1]]}
                            <Timer {item} id={id.split("#")[1]} {today} style="font-size: {item.auto !== false ? autoSize : fontSize}px;" />
                        {/if}
                    {:else if id.includes("variables")}
                        {#if $variables[id.split("#")[1]]}
                            <Variable id={id.split("#")[1]} style="font-size: {item.auto !== false ? autoSize : fontSize}px;" />
                        {/if}
                    {:else}
                        {id}
                    {/if}
                </div>
            {/if}
        </span>
    </div>
</div>

<style>
    .item {
        font-family: Arial, Helvetica, sans-serif;

        border-width: 0;
        border-style: solid;

        /* make label visible */
        overflow: visible !important;
    }

    .item.border {
        outline: calc(3px * var(--scale, 1)) solid var(--labelColor);
        outline-offset: 0;
    }

    .align {
        height: 100%;
        display: flex;
        text-align: center;
        align-items: center;
    }

    .align.internet {
        contain: paint;
    }

    /* Position the slide within the area left below an inside label. */
    .align.internet > span {
        position: relative;
    }

    .label.internet {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .align div,
    .align :global(.item) {
        width: 100%;
        height: 100%;
        color: unset;
        /* overflow-wrap: break-word; */
    }

    .isDisabledVariable {
        display: none;
    }

    .label {
        position: absolute;
        top: 0;
        transform: translateY(calc(-100% - 3px * var(--scale, 1)));
        width: 100%;

        background: rgb(0 0 0 / 0.4);
        color: var(--labelColor);

        /* RESET LABEL STYLE */
        font-family: sans-serif;
        font-size: 42px;
        -webkit-text-stroke-width: 0;
        text-shadow: none;

        font-weight: normal;
        font-style: normal;
        text-align: center;
        text-transform: none;

        line-height: normal;
        letter-spacing: normal;
        word-spacing: normal;
    }

    .label.inside {
        transform: none;
        z-index: 1;
    }
    /* keep the content below an inside label so the label does not cover the first line */
    .item.labelInside .align {
        box-sizing: border-box;
        padding-top: var(--labelHeight);
    }

    .align :global(.item .align) {
        align-items: var(--align);
    }
    .align :global(.item .align .lines) {
        text-align: var(--text-align);
    }
</style>
