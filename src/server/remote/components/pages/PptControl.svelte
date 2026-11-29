<script lang="ts">
    import { send } from "../../util/socket"
    import { isConnected, outData, pptState } from "../../util/stores"

    $: slide = $outData?.slide
    $: state = $pptState && $pptState.id === slide?.id ? $pptState : null

    // do not queue a click while offline
    function go(action: "API:previous_slide" | "API:next_slide" | "API:clear_all") {
        if ($isConnected) send(action)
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

    <section class="notes" aria-label="Speaker notes">
        {#if !state}
            <p class="muted">Waiting for the presentation...</p>
        {:else if state.notes}
            <p>{state.notes}</p>
        {:else}
            <p class="muted">No notes for this slide.</p>
        {/if}
    </section>

    <button type="button" class="clear" disabled={!$isConnected} on:click={() => go("API:clear_all")}>Clear</button>

    <div class="nav">
        <button type="button" class="prev" disabled={!$isConnected} on:click={() => go("API:previous_slide")}>Previous</button>
        <button type="button" class="next" disabled={!$isConnected} on:click={() => go("API:next_slide")}>Next</button>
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
