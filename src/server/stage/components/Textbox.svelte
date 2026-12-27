<script lang="ts">
    import { onDestroy, onMount } from "svelte"
    import type { Item } from "../../../types/Show"
    import Button from "../../common/components/Button.svelte"
    import Icon from "../../common/components/Icon.svelte"
    import autosize, { MAX_FONT_SIZE } from "../../common/util/autosize"
    import { customIcons } from "../../common/util/customIcons"
    import { internet } from "../../common/util/internet"
    import { previewColor } from "../../common/util/previewStyle"
    import { createVirtualBreaks } from "../../common/util/show"
    import { getStyles, scaleStylePx } from "../../common/util/style"
    import { getDynamicValue, replaceDynamicValues } from "../helpers/show"
    import Clock from "../items/Clock.svelte"
    import { chordOffset, chordTokens, type ChordToken } from "../util/chordTokens"
    import { stageBox, stageClock, stageNumber, stageStyle, stageText } from "../util/stagePresentation"
    import { send } from "../util/socket"
    import { dictionary, updateTransposed, variables } from "../util/stores"
    import { _getDynamicValue } from "../util/itemHelpers"
    import { getItemText } from "../helpers/textStyle"

    export let showId: string
    export let item: Item
    export let stageItem: any = {}
    export let style: boolean = true
    export let originalStyle: boolean = false // keep the slide item's own box/position/text styles ("Keep Style")
    export let autoStage: boolean = true
    export let chords: boolean = false
    export let fontSize: number = 0
    export let autoSize: boolean = true
    export let ratio: number = 1
    export let maxLines: number = 0 // stage next item preview
    export let customStyle: string = ""
    export let clickRevealed: boolean = false
    export let revealed = -1

    // dynamic resolution
    let resolution = { width: window.innerWidth, height: window.innerHeight }
    // uniform scale for px values (the "Keep Style" canvas is scaled as one picture, so it stays 1 there)
    const scale = originalStyle ? 1 : Math.min(resolution.width / 1920, resolution.height / 1080) || 1
    const { boxStyle, values: itemStyles, bounds: newSizes } = stageBox(item.style, resolution)
    let itemStyle = scaleStylePx(boxStyle, scale, ["top", "left", "width", "height"])
    // keep the item's original bounds when rendering inside a slide-resolution canvas ("Keep Style")
    if (autoStage && !originalStyle) itemStyle = itemStyle + newSizes

    $: lineGap = stageNumber(item?.specialStyle?.lineGap)
    $: lineRadius = stageNumber(item?.specialStyle?.lineRadius || 0)
    $: lineBg = previewColor(item?.specialStyle?.lineBg)
    $: lineStyleBox = lineGap ? `gap: ${lineGap * scale}px;` : ""
    $: lineStyle = (lineRadius ? `border-radius: ${lineRadius * scale}px;` : "") + (lineBg ? `background: ${lineBg};` : "")

    // AUTO SIZE

    let loaded = false
    onMount(() => {
        loaded = true

        // update on first load
        setTimeout(calculateAutosize, 400)
    })

    let alignElem: HTMLElement | undefined

    $: if (autoSize && loaded) calculateAutosize()
    $: if ($variables) setTimeout(calculateAutosize, 50)
    let loopStop: any = null
    function calculateAutosize() {
        if (loopStop || !alignElem || !autoSize) return
        loopStop = setTimeout(() => (loopStop = null), 200)

        let type = item?.textFit || "shrinkToFit"
        let defaultFontSize
        let maxFontSize

        if (stageItem?.type !== "text") type = stageItem?.textFit || "growToFit"
        let itemFontSize = Number(getStyles(stageStyle(stageItem?.style), true)?.["font-size"] || "") || 100
        defaultFontSize = itemFontSize * scale
        maxFontSize = MAX_FONT_SIZE * scale
        if (type === "growToFit" && itemFontSize !== 100) maxFontSize = itemFontSize * scale

        let textQuery = ""
        if ((item.type || "text") === "text") {
            // elem = elem.querySelector(".align")
            textQuery = ".lines .break span"
        } else {
            // type = "growToFit"
            if (item.type === "slide_tracker") textQuery = ".progress div"
        }

        fontSize = autosize(alignElem, { type, textQuery, defaultFontSize, maxFontSize })
    }

    // CHORDS

    // WIP auto size here does not set correct size in stage output
    let chordLines: ChordToken[][] = []
    $: if (chords && item.lines) createChordLines()
    function createChordLines() {
        chordLines = []
        if (!Array.isArray(item.lines)) return
        item.lines.forEach((line, i) => {
            const tokens = chordTokens(line)
            if (tokens.length) chordLines[i] = tokens
        })
    }

    function lanChordHtml(tokens: ChordToken[]) {
        return tokens.map(({ kind, value, offset }) => `<span class="${kind}"${offset ? ` style="${chordOffset(offset, scale)}"` : ""}>${value}</span>`).join("")
    }

    let thisElem: HTMLElement | undefined
    let actionButtons: boolean = false
    function toggleActions(e: any) {
        if (e.target.closest("button")) return

        if (actionButtons) {
            setTimeout(() => {
                actionButtons = false
            }, 20)
        } else {
            actionButtons = true
        }
    }

    function closeActions(e: any) {
        if (e.target.closest("button") || e.target.closest(".item") === thisElem) return

        setTimeout(() => {
            actionButtons = false
        }, 20)
    }

    function getCustomStyle(style: string) {
        if (!style) return

        // reset item styles (as it's set in parent item) - unless keeping the slide item's own layout
        if (!originalStyle) style += "display: contents;"

        return style
    }

    // CHORDS TRANSPOSE

    const defaultChords = new Map<string, string>()
    let amountTransposed: number = 0
    $: if (showId && chordLines.length && $updateTransposed) getTransposed()
    function getTransposed() {
        const transposed = JSON.parse(localStorage.transposed || "{}")
        if (typeof transposed[showId] === "number") transpose(transposed[showId])
    }
    function transpose(action: "up" | "down" | "reset" | number) {
        if (action === "reset") amountTransposed = 0
        else if (action === "up") amountTransposed++
        else if (action === "down") amountTransposed--
        else if (typeof action === "number") amountTransposed = action

        if (typeof action !== "number") updateTransposed.set($updateTransposed + 1)

        // save
        const transposed = JSON.parse(localStorage.transposed || "{}")
        transposed[showId] = amountTransposed
        localStorage.transposed = JSON.stringify(transposed)

        item.lines?.forEach((line) => {
            if (!Array.isArray(line.chords) || !line.chords.length || !line.text) return

            let chords = JSON.parse(JSON.stringify(line.chords || []))
            chords?.forEach((chord: any) => {
                if (!chord || typeof chord.key !== "string") return
                if (!defaultChords.has(chord.id)) defaultChords.set(chord.id, chord.key)

                const rootNote = defaultChords.get(chord.id)!

                if (action === "reset") {
                    chord.key = rootNote
                    return
                }

                chord.key = transposeChord(rootNote, amountTransposed)
            })

            line.chords = chords
        })

        createChordLines()
    }

    const notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    function transposeChord(chord: string, semitones: number) {
        // split the chord into root note, bass note, and chord quality
        const match = chord.match(/([A-G]#?)(\/[A-G]#?)?(.*)/)
        if (!match || (internet && match.index !== 0)) return chord
        let [, rootNote, bassNote, chordQuality] = match

        const transposedRootNote = transposeNote(rootNote)
        if (bassNote) bassNote = "/" + transposeNote(bassNote.slice(1))

        function transposeNote(note: string) {
            let index = notes.indexOf(note.toUpperCase())
            let transposedIndex = (index + semitones) % 12
            if (transposedIndex < 0) transposedIndex += 12

            return notes[transposedIndex]
        }

        return transposedRootNote + (bassNote || "") + chordQuality
    }

    // UPDATE DYNAMIC VALUES e.g. {time_} EVERY SECOND
    // & update instantly when variables or item change
    $: slideText = getItemText(item)
    $: hasDynamicValues = !internet && slideText.includes("{")

    // only update if text contains dynamic values
    $: if (hasDynamicValues) startInterval()
    else stopInterval()
    let dynamicInterval: NodeJS.Timeout | null = null
    function startInterval() {
        stopInterval()
        dynamicInterval = setInterval(update, 1000)
    }
    function stopInterval() {
        if (dynamicInterval) clearInterval(dynamicInterval)
        dynamicInterval = null
    }

    let updateDynamic = 0
    $: if ($variables || item) setTimeout(update)
    function update() {
        if (!hasDynamicValues) return
        updateDynamic++
    }

    onDestroy(() => {
        stopInterval()
        if (eventTimeout) clearTimeout(eventTimeout)
        if (blockTimeout) clearTimeout(blockTimeout)
        if (cssInterval) clearInterval(cssInterval)
    })

    // Keep Style passes zero to retain the authored text size. Chords still
    // need a numeric size to position the lyric spacers and labels.
    $: chordBase = fontSize || (internet && originalStyle ? Number(itemStyles["font-size"]) || Number(getStyles(stageStyle(item.lines?.[0]?.text?.[0]?.style, "text"), true)["font-size"]) || 100 : 0)
    $: chordFontSize = chordLines.length ? stageNumber(stageItem?.chords?.size || stageItem?.chordsData?.size || 60, 60, 1, 800) * 0.65 : 0
    $: chordColor = previewColor(stageItem?.chords?.color || stageItem?.chordsData?.color) || "#FF851B"
    $: chordOffsetY = stageNumber(stageItem?.chords?.offsetY || (internet && stageItem?.chordsData?.offsetY) || 0, 0, -16384)
    $: chordsStyle = chordLines.length ? `--chord-size: ${chordBase * (chordFontSize / 100)}px;--chord-color: ${chordColor};--scale: ${scale};` : `--scale: ${scale};`

    $: hasActions = !internet && !!(item.button?.press || item.button?.release)

    function press() {
        if (!hasActions || !item.button?.press) return
        send("RUN_ACTION", { id: item.button.press })
    }

    function release() {
        if (!hasActions || !item.button?.release) return
        send("RUN_ACTION", { id: item.button.release })
    }

    // Event deduplication variables
    let lastEventType: string = ""
    let eventTimeout: NodeJS.Timeout | null = null
    let isEventBlocked: boolean = false
    let blockTimeout: NodeJS.Timeout | null = null

    // Detect mobile browsers that fire both touch and pointer events
    const isMobileBrowser = typeof navigator !== "undefined" && (/Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || /SamsungBrowser/i.test(navigator.userAgent))

    function clearEventType() {
        lastEventType = ""
    }

    function setEventType(type: string) {
        lastEventType = type
        if (eventTimeout) clearTimeout(eventTimeout)
        // Clear the event type after a short delay to allow for proper event handling
        eventTimeout = setTimeout(clearEventType, 200)
    }

    function blockEvents() {
        isEventBlocked = true
        if (blockTimeout) clearTimeout(blockTimeout)
        // Block events for a shorter period - just enough to prevent double-firing
        blockTimeout = setTimeout(() => {
            isEventBlocked = false
        }, 100)
    }

    // Touch event handlers for mobile browsers (iOS Safari, Android Chrome, Samsung Internet, etc.)
    function handleTouchStart(e: TouchEvent) {
        // Block if events are currently blocked or wrong event type
        if (isEventBlocked || (lastEventType && lastEventType !== "touch")) return

        setEventType("touch")

        // Only handle press/release actions
        if (hasActions) {
            // Prevent default only for press/release actions to stop ghost clicks
            if (isMobileBrowser) {
                e.preventDefault()
                e.stopPropagation()
            }
            blockEvents() // Block rapid-fire events
            press()
        }
        // For transpose/click actions, don't prevent default - let click events bubble
    }

    function handleTouchEnd(e: TouchEvent) {
        // Only handle if we're in a touch sequence
        if (lastEventType !== "touch") return

        // Only handle press/release actions
        if (hasActions) {
            // Prevent default only for press/release actions
            if (isMobileBrowser) {
                e.preventDefault()
                e.stopPropagation()
            }
            release()
        }
        // For transpose/click actions, don't prevent default - let click events bubble
    }

    // Mouse event handlers for desktop compatibility (fallback for older browsers)
    function handleMouseDown() {
        // Skip on mobile or if wrong event type or events blocked
        if (isMobileBrowser || isEventBlocked || lastEventType === "pointer" || lastEventType === "touch") return

        setEventType("mouse")
        if (hasActions) {
            blockEvents()
            press()
        }
    }

    function handleMouseUp() {
        // Only handle if we're in a mouse sequence and not mobile
        if (isMobileBrowser || lastEventType !== "mouse") return

        if (hasActions) {
            release()
        }
    }

    // Pointer event handlers for modern browsers (preferred for desktop)
    function handlePointerDown(e: PointerEvent) {
        // Block if events are blocked
        if (isEventBlocked) return

        // On mobile, completely ignore pointer events if we have touch events
        if (isMobileBrowser) {
            if (e.pointerType === "touch") return // Touch events handle this
            // For non-touch pointer events on mobile (stylus, etc.)
            if (lastEventType === "touch") return
        }

        if (e.pointerType === "touch") {
            if (lastEventType === "touch") return
            setEventType("touch")
        } else {
            if (lastEventType === "mouse" || lastEventType === "touch") return
            setEventType("pointer")
        }

        if (hasActions) {
            blockEvents()
            press()
        }
    }

    function handlePointerUp(e: PointerEvent) {
        // On mobile, ignore pointer events completely
        if (isMobileBrowser && e.pointerType === "touch") return

        if (e.pointerType === "touch" && lastEventType !== "touch") return
        if (e.pointerType !== "touch" && lastEventType !== "pointer") return

        if (hasActions) {
            release()
        }
    }

    // Keyboard event handler for accessibility
    function handleKeyDown(e: KeyboardEvent) {
        if (!internet && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault()
            press()
        }
    }

    function handleKeyUp(e: KeyboardEvent) {
        if (!internet && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault()
            release()
        }
    }

    function getVariableNameId(name: string) {
        if (typeof name !== "string") return ""
        return name.toLowerCase().trim().replaceAll(" ", "_")
    }

    function createCSSVariables(variableUpdater: any, _updateTrigger: any = null) {
        if (!variableUpdater) return ""
        const numberVariables = Object.values(variableUpdater).filter((a: any) => a && (a.type === "number" || a.type === "random_number" || (a.type === "text" && a.text?.includes("{"))))
        let css = numberVariables.reduce((css: string, v: any) => (css += `--variable-${getVariableNameId(v.name)}: ${v.type === "text" ? _getDynamicValue(v.text || "") : (v.number ?? (v.default || 0))};`), "")

        css += `--slide-group-color: ${_getDynamicValue("slide_group_color")};`
        css += `--slide-group-next-color: ${_getDynamicValue("slide_group_next_color")};`
        css += `--slide-group-upcoming-color: ${_getDynamicValue("slide_group_upcoming_color")};`

        return css
    }

    let updateTrigger = 0
    const cssInterval = internet ? null : setInterval(() => updateTrigger++, 1000)

    $: cssVariables = internet ? "" : createCSSVariables($variables, updateTrigger)
</script>

<svelte:window on:click={closeActions} />

<!-- bind:offsetHeight={height} -->
<div
    bind:this={thisElem}
    class="item"
    class:clicked={hasActions}
    style={style ? (getCustomStyle(itemStyle) || "") + cssVariables : null}
    class:chords={chordLines.length}
    class:clickable={hasActions}
    class:reveal={item.clickReveal && !clickRevealed}
    on:click={toggleActions}
    on:keydown={handleKeyDown}
    on:keyup={handleKeyUp}
    on:pointerdown={handlePointerDown}
    on:pointerup={handlePointerUp}
    on:touchstart={handleTouchStart}
    on:touchend={handleTouchEnd}
    on:mousedown={handleMouseDown}
    on:mouseup={handleMouseUp}
    {...internet ? {} : { role: "button", tabindex: hasActions ? 0 : -1 }}
>
    <!-- can have more actions here if needed -->
    {#if actionButtons && (chordLines.length || false)}
        <div class="actions">
            {#if chordLines.length}
                <div class="flex">
                    <p style="margin-inline-end: 8px;">Transpose</p>
                    <Button on:click={() => transpose("down")} title={$dictionary?.edit?.transpose_down} dark>{"-1"}</Button>
                    <Button on:click={() => transpose("reset")} title={$dictionary?.actions?.reset} dark>{"0"}</Button>
                    <Button on:click={() => transpose("up")} title={$dictionary?.edit?.transpose_up} dark>{"+1"}</Button>
                </div>
            {/if}
        </div>
    {/if}

    {#if item.lines}
        <div class="align" style={style ? stageStyle(item.align, "align") : null} bind:this={alignElem}>
            <div class="lines" style="{style ? lineStyleBox : ''}{chordsStyle}">
                {#each internet ? item.lines : createVirtualBreaks(item.lines) as line, i}
                    {#if !maxLines || i < maxLines}
                        <!-- WIP chords are way bigger than stage preview for some reason -->
                        {#if chordLines[i]}
                            <div class:first={i === 0} class="break chords" style="--font-size: {chordBase}px;--offsetY: {chordOffsetY * scale}px;">
                                {#if internet}
                                    {#each chordLines[i] as token}
                                        <span class={token.kind} style={chordOffset(token.offset, scale)}>{token.value}</span>
                                    {/each}
                                {:else}
                                    {@html lanChordHtml(chordLines[i])}
                                {/if}
                            </div>
                        {/if}
                        <div class="break" class:reveal={item?.lineReveal && revealed < i} style="{style ? lineStyle : ''}{style ? stageStyle(line.align, 'align') : ''}">
                            {#each line.text || [] as text}
                                {@const spanStyle = (style ? scaleStylePx(stageStyle(text.style, "text"), scale) + (fontSize ? "font-size: " + fontSize + "px;" : "") : "font-size: " + fontSize + "px;") + stageStyle(customStyle, "text")}
                                {#if internet}
                                    <span style={spanStyle}>{stageText(text.value)}</span>
                                {:else}
                                    {@const value = text.value?.replaceAll("\n", "<br>") || "<br>"}
                                    {#key updateDynamic}
                                        {#await replaceDynamicValues(value)}
                                            <span style={spanStyle}>{@html getDynamicValue(value)}</span>
                                        {:then newValue}
                                            <span style={spanStyle}>{@html newValue}</span>
                                        {/await}
                                    {/key}
                                {/if}
                            {/each}
                        </div>
                    {/if}
                {/each}
            </div>
        </div>
        <!-- {:else if item?.type === "media"}
        {#if item.src}
            {#if getMediaType(getExtension(item.src)) === "video"}
                <video src={item.src} muted={true}>
                    <track kind="captions" />
                </video>
            {:else}
                <Image src={item.src} alt="" style="width: 100%;height: 100%;object-fit: {item.fit || 'contain'};filter: {item.filter};{item.flipped ? 'transform: scaleX(-1);' : ''}" />
            {/if}
        {/if} -->
        <!-- {:else if item?.type === "camera"} -->
        <!-- {:else if item?.type === "timer"}
        <Timer {item} id={item.timerId || ""} {today} style="font-size: {fontSize}px;" /> -->
    {:else if item?.type === "clock"}
        <Clock autoSize={fontSize} {...stageClock(item.clock)} />
        <!-- {:else if item?.type === "events"}
        <DynamicEvents {...item.events} /> -->
        <!-- {:else if item?.type === "variable"}
        <Variable {item} style="font-size: {fontSize}px;" /> -->
    {:else if item?.type === "icon"}
        {#if !internet && item.customSvg}
            <div class="customIcon">
                {@html item.customSvg}
            </div>
        {:else if !internet || (!item.customSvg && typeof item.id === "string" && Object.hasOwn(customIcons, item.id))}
            <Icon style="zoom: {1 / ratio};" id={item.id || ""} fill white custom />
        {/if}
    {/if}
</div>

<style>
    /* default stage item */
    .item {
        color: white;
        /* font-size: 100px; */
        font-family: unset;
        line-height: 1.1;
        /* -webkit-text-stroke-color: #000000;
        paint-order: stroke fill;
        text-shadow: 2px 2px 10px #000000; */

        /* border-style: solid;
        border-width: 0px;
        border-color: #ffffff; */

        height: 150px;
        width: 400px;

        /* click event */
        pointer-events: initial;
    }

    .item.reveal {
        outline: 1px solid red;
        opacity: 0.6;
    }
    .item .break.reveal {
        outline: 1px solid red;
        outline-offset: -2px;
        opacity: 0.7;
    }

    .clickable {
        cursor: pointer;
        user-select: none;
        touch-action: manipulation; /* Optimizes touch interactions */
        -webkit-touch-callout: none; /* Prevents iOS callout menu */
        -webkit-user-select: none; /* Additional iOS user-select prevention */
    }
    .clickable:active {
        filter: brightness(0.8);
    }

    /* iOS Safari specific optimizations */
    @supports (-webkit-touch-callout: none) {
        .clickable {
            -webkit-tap-highlight-color: transparent; /* Removes tap highlight */
        }
    }

    .actions {
        position: absolute;
        bottom: 0;
        left: 50%;
        /* transform: translate(-50%, 100%); */
        transform: translateX(-50%);

        /* background-color: rgb(0 0 0 / 0.5); */
        background-color: var(--primary);
        padding: 5px 10px;
        font-size: 0.8em;
        z-index: 5;

        /* reset */
        color: var(--text);
        font-weight: initial;
    }

    .flex {
        display: flex;
        align-items: center;
    }

    .align {
        height: 100%;
        display: flex;
        text-align: center;
        align-items: center;
    }

    .lines {
        /* overflow-wrap: break-word;
    font-size: 0; */
        width: 100%;

        display: flex;
        flex-direction: column;
        text-align: center;
        justify-content: center;
    }

    .break {
        width: 100%;

        font-size: 0; /* auto size fix */
        /* height: 100%; */
        user-select: text;

        overflow-wrap: break-word;
        /* line-break: after-white-space;
    -webkit-line-break: after-white-space; */

        text-wrap: balance; /* balanced breaking, looks much cleaner */
        white-space: pre-wrap; /* preserve special spaces from Text edit */
    }

    /* span {
    display: inline;
    white-space: initial;
    color: white;
  } */

    .break :global(span) {
        font-size: 100px;
    }

    /* chords */
    .break.chords :global(.invisible) {
        opacity: 0;
        font-size: var(--font-size);
        line-height: 0;
    }
    .break.chords :global(.chord) {
        position: absolute;
        color: var(--chord-color);
        font-size: var(--chord-size) !important;
        font-weight: bold;

        transform: translate(0, calc(-55% - 2px * var(--scale, 1) - var(--offsetY)));
        line-height: initial;
        z-index: 2;
    }
    .break.chords {
        line-height: 0.5em;
        max-height: calc(15px * var(--scale, 1));
        position: relative;

        /* reset */
        font-weight: normal;
        font-style: normal;
    }
    .break.chords.first {
        line-height: var(--chord-size) !important;
    }

    .item.chords,
    .item.chords .align {
        overflow: visible;
    }
    .lines {
        line-height: calc(var(--chord-size) * 1.2 + 4px * var(--scale, 1)) !important;
    }

    /* custom svg icon */

    .customIcon,
    .customIcon :global(svg) {
        width: 100%;
        height: 100%;
    }
</style>
