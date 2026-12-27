<script lang="ts">
    import { stageImage, stageMediaStyle } from "../util/stagePresentation"

    export let path: string
    export let mediaStyle: any = {}

    let errorLoading = false
    $: if (path) errorLoading = false
    function error() {
        errorLoading = true
    }

    // path starting at "/" auto completes to app root, but should be file://
    $: if (typeof path === "string" && path[0] === "/") path = `file://${path}`

    $: mediaStyleString = stageMediaStyle(mediaStyle)
</script>

{#key path}
    <div style="height: 100%;">
        {#if !errorLoading && stageImage(path)}
            <img src={path} on:error={error} style={mediaStyleString} />
        {/if}
    </div>
{/key}

<style>
    div {
        /* position: relative; */
        position: absolute;
        width: 100%;
        height: 100%;
        display: flex;
        justify-content: center;
        align-items: center;
    }

    div :global(.media) {
        max-width: 100%;
        max-height: 100%;
    }

    img {
        height: 100%;
        width: 100%;

        /* STAGE */
        object-fit: contain;
    }
</style>
