<script lang="ts">
    import { remoteStep } from "../../../../common/presentation/pptStep"
    import { send } from "../../util/socket"
    import { isConnected, outData, pptImages, pptState } from "../../util/stores"

    $: slide = $outData?.slide
    $: state = $pptState && $pptState.id === slide?.id ? $pptState : null

    // the pictures belong to one slide: never show the picture of another position
    $: images = state && $pptImages && $pptImages.id === state.id && $pptImages.position === state.position ? $pptImages : null

    // do not queue a click while offline
    function go(action: "API:clear_all") {
        if ($isConnected) send(action)
    }

    // Next and Previous carry the token of the deck this view shows: a press while the view still shows an older deck advances nothing
    function step(direction: "next" | "previous") {
        const request = remoteStep(direction, state)
        if ($isConnected && request) send(request.channel, request.data)
    }
</script>

<div class="ppt">
    <header>
        <span class="count">{state ? (state.ended ? "End" : `${state.position} / ${state.slides}`) : "- / -"}</span>
        <h2>{state?.title || slide?.name || ""}</h2>
        {#if state?.clicks && !state.ended}
            <span class="clicks">Click {Math.min(state.click ?? 0, state.clicks)} of {state.clicks}</span>
        {/if}
    </header>

    <div class="body">
        <div class="slides">
            {#if state?.ended}
                <div class="end">End of slideshow</div>
            {:else if images?.current}
                <img class="current" src={images.current} alt="Current slide" draggable="false" />
            {/if}
        </div>

        <div class="side">
            {#if images?.next && !state?.ended}
                <figure class="next">
                    <figcaption>Next</figcaption>
                    <img src={images.next} alt="Next slide" draggable="false" />
                </figure>
            {/if}

            <section class="notes" aria-label="Speaker notes">
                {#if !state}
                    <p class="muted">Waiting for the presentation...</p>
                {:else if state.notes}
                    <p>{state.notes}</p>
                {:else}
                    <p class="muted">No notes for this slide.</p>
                {/if}
            </section>
        </div>
    </div>

    <button type="button" class="clear" disabled={!$isConnected} on:click={() => go("API:clear_all")}>Clear</button>

    <div class="nav">
        <button type="button" class="prev" disabled={!$isConnected} on:click={() => step("previous")}>Previous</button>
        <button type="button" class="next" disabled={!$isConnected} on:click={() => step("next")}>Next</button>
    </div>
</div>

<style>
    .ppt {
        display: flex;
        flex-direction: column;
        gap: 12px;
        flex: 1;
        min-height: 0;
        height: 100%;
        padding: 12px;
        box-sizing: border-box;
        color: var(--operator-text, var(--text));
    }

    header {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .count {
        font-size: 1.5rem;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--operator-amber, var(--secondary));
    }
    .clicks {
        font-size: 1rem;
        color: var(--operator-muted, inherit);
    }
    h2 {
        margin: 0;
        font-size: 1.15rem;
        overflow-wrap: anywhere;
    }

    .body {
        display: flex;
        flex-direction: column;
        gap: 12px;
        flex: 1;
        min-height: 0;
    }
    .slides,
    .side {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-height: 0;
    }
    .side {
        flex: 1;
    }
    .current {
        width: 100%;
        max-height: 34vh;
        object-fit: contain;
        border-radius: 8px;
        background: var(--operator-preview, #070707);
    }
    .end {
        padding: 24px;
        text-align: center;
        font-size: 1.5rem;
        font-weight: 700;
        border-radius: 8px;
        background: var(--operator-surface, var(--primary-darker));
    }
    .next {
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .next figcaption {
        font-size: 0.9rem;
        color: var(--operator-muted, inherit);
    }
    .next img {
        width: 45%;
        border-radius: 6px;
        background: var(--operator-preview, #070707);
    }
    /* laptop and desktop: the current slide large on the left, the next slide and the notes on the right */
    @media (min-width: 1000px) {
        .body {
            flex-direction: row;
        }
        .slides {
            flex: 3;
            justify-content: flex-start;
        }
        .current {
            max-height: none;
            height: auto;
        }
        .side {
            flex: 2;
        }
        .next img {
            width: 60%;
        }
    }

    .notes {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 12px;
        border-radius: 12px;
        background: var(--operator-surface, var(--primary-darker));
        border: 1px solid var(--operator-border, transparent);
        -webkit-overflow-scrolling: touch;
    }
    .notes p {
        margin: 0;
        font-size: 1.25rem;
        line-height: 1.5;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }
    .notes .muted {
        font-size: 1rem;
        color: var(--operator-muted, inherit);
    }

    .nav {
        display: grid;
        grid-template-columns: 1fr 1.4fr;
        gap: 10px;
    }
    .nav button {
        min-height: 72px;
        border: none;
        border-radius: 8px;
        font-size: 1.3rem;
        font-weight: 700;
        cursor: pointer;
    }
    .prev {
        background: var(--operator-raised, var(--primary-lighter));
        color: var(--operator-text, var(--text));
    }
    .next {
        background: var(--operator-amber, var(--secondary));
        color: var(--operator-on-amber, #211506);
    }
    .clear {
        min-height: 48px;
        border: none;
        border-radius: 8px;
        font-size: 1rem;
        font-weight: 700;
        cursor: pointer;
        background: var(--operator-crimson, #810e0e);
        color: var(--operator-text, var(--text));
    }
    .clear:disabled,
    .nav button:disabled {
        opacity: 0.45;
        cursor: not-allowed;
    }
</style>
