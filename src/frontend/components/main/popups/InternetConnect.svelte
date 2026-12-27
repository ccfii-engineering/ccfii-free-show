<script lang="ts">
    import qrcode from "qrcode-generator"
    import { onMount } from "svelte"
    import { Main } from "../../../../types/IPC/Main"
    import { internetDurations, type Clients, type InternetCommand, type InternetDuration, type InternetStatus } from "../../../../types/Socket"
    import { requestMain } from "../../../IPC/main"
    import MaterialButton from "../../inputs/MaterialButton.svelte"

    export let app: Clients
    export let internet = false

    const names = { REMOTE: "RemoteShow", STAGE: "StageShow", CONTROLLER: "ControlShow", OUTPUT_STREAM: "OutputShow" }
    let status: InternetStatus = { state: "off" }
    let duration: InternetDuration = "until-stopped"
    let copied = ""
    let request = 0
    let pending: InternetCommand["action"] | undefined
    let initial = true
    $: busy = initial || (pending !== undefined && pending !== "status")
    async function update(action: InternetCommand["action"] = "status") {
        if (pending && action === "status") return
        const serial = ++request
        pending = action
        if (action === "start" || action === "stop") copied = ""
        const next = await requestMain(Main.INTERNET_CONNECT, { app, action, duration: action === "start" ? duration : undefined }, undefined, 3000)
        if (serial !== request) return
        pending = undefined
        status = next || { state: "error" }
        if (status.duration !== undefined) duration = status.duration
        if (initial && (status.state === "live" || status.state === "connecting")) internet = true
        initial = false
    }

    onMount(() => {
        void update()
        const interval = setInterval(() => update(), 1500)
        return () => clearInterval(interval)
    })

    function durationLabel(value: InternetDuration) {
        if (value === "until-stopped") return "Until stopped"
        return value === 1 ? "1 hour" : `${value} hours`
    }

    function qrImage(url: string) {
        const qr = qrcode(0, "M")
        qr.addData(url)
        qr.make()
        return qr.createDataURL(6, 24)
    }
    $: url = status.url
    $: qr = url ? qrImage(url) : ""
    $: sharing = status.state === "live" || status.state === "connecting"

    async function copyLink() {
        if (!url) return
        try {
            await navigator.clipboard.writeText(url)
            copied = "Link copied"
        } catch {
            copied = "Select the link to copy it manually"
        }
    }
</script>

<div class="switch">
    <MaterialButton variant={internet ? "outlined" : "contained"} on:click={() => (internet = false)}>Local network</MaterialButton>
    <MaterialButton variant={internet ? "contained" : "outlined"} on:click={() => (internet = true)}>Internet{sharing ? " · " + (status.state === "live" ? "Live" : "Connecting") : ""}</MaterialButton>
</div>

{#if internet}
    <section>
        <strong>{names[app]} · freeshow.ccfii.org</strong>
        <p>
            {#if app === "REMOTE" || app === "CONTROLLER"}
                Anyone with this link can control the presentation{app === "REMOTE" ? " after any required sign-in" : ""}. Share only with trusted operators.
            {:else if app === "STAGE"}
                Anyone with this link can open enabled layouts and see their content. Layout passwords still apply. Stage actions are disabled.
            {:else}
                Anyone with this link can view the selected output. Video only.
            {/if}
        </p>
        {#if url}
            <img src={qr} alt="Scan to open {names[app]} over the internet" />
            <span class="link">{url}</span>
            <span role="status">{status.expiresAt ? "Expires " + new Date(status.expiresAt).toLocaleString() : "Until stopped"} · {status.viewers || 0} connected</span>
            <div class="controls">
                <MaterialButton variant="contained" on:click={copyLink}>Copy link</MaterialButton>
                {#if status.expiresAt && typeof status.duration === "number"}
                    <MaterialButton variant="outlined" disabled={busy || status.extending} on:click={() => update("extend")}>{status.extending ? "Extending…" : "Extend session by " + durationLabel(status.duration)}</MaterialButton>
                {/if}
                <MaterialButton variant="outlined" disabled={busy} on:click={() => update("start")}>Replace link</MaterialButton>
            </div>
            {#if status.extensionFailed}<span role="alert">Extension unconfirmed. The displayed expiry still applies. Try again.</span>{/if}
            {#if copied}<span role="status">{copied}</span>{/if}
        {:else if sharing}
            <span role="status">Connecting…</span>
        {:else}
            {#if status.state === "unavailable"}
                <span role="alert">Enable this app and check that its local port is available.</span>
            {:else if status.state === "error"}
                <span role="alert">Could not reach the relay. Check your connection and try again.</span>
            {:else if status.state === "expired"}
                <span role="status">The last link expired.</span>
            {/if}
            <label>
                Session duration
                <select bind:value={duration} disabled={busy}>
                    {#each internetDurations as option}
                        <option value={option}>{durationLabel(option)}</option>
                    {/each}
                </select>
            </label>
            <MaterialButton variant="contained" disabled={busy} on:click={() => update("start")}>Start sharing</MaterialButton>
        {/if}
        {#if sharing}
            <MaterialButton variant="outlined" red on:click={() => update("stop")}>Stop sharing and revoke link</MaterialButton>
        {/if}
        <small>Local connections stay available. {sharing ? "Sharing continues when you close this window." : "Sharing is off until you start it."}</small>
    </section>
{/if}

<style>
    .switch,
    .controls {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px;
    }

    select {
        margin-left: 8px;
        padding: 8px;
        border: 1px solid var(--primary-lighter);
        border-radius: 4px;
        background: var(--primary-darkest);
        color: inherit;
        font: inherit;
    }

    .switch {
        margin-bottom: 16px;
    }

    section {
        display: flex;
        flex-direction: column;
        gap: 12px;
        align-items: center;
        text-align: center;
        max-width: 460px;
        margin: auto;
    }

    p {
        margin: 0;
        line-height: 1.4;
    }

    img {
        max-width: min(100%, 270px);
        border-radius: 4px;
    }

    .link {
        overflow-wrap: anywhere;
        max-width: 100%;
        user-select: all;
        cursor: text;
        font-size: 0.9em;
    }
</style>
