<svelte:options immutable />

<script lang="ts">
    export let text: string = ""
    export let autoSize: number = 100
</script>

{#if text}
    <!-- plain text only, never HTML -->
    <div class="autoFontSize" style="font-size: {autoSize}px;">{text}</div>
{/if}

<style>
    div {
        font-size: 100px;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }
</style>
