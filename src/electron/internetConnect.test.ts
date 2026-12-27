import { once } from "node:events"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { io } from "socket.io-client"
import { WebSocket } from "ws"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { createRelay } from "../../scripts/connect-relay.mjs"
import type { Clients, InternetDuration, Message } from "../types/Socket"

const mocks = vi.hoisted(() => ({
    relay: "",
    calls: [] as string[],
    hosts: [] as WebSocket[],
    toApp: vi.fn(),
    ipc: new Map<string, (event: unknown, msg: Message) => void>(),
    getOutput: vi.fn()
}))

vi.mock("ws", async (importOriginal) => {
    const original = await importOriginal<{ WebSocket: typeof WebSocket }>()
    class LocalHost extends original.WebSocket {
        constructor(url: string, options: any) {
            mocks.calls.push(url)
            super(url.replace("wss://freeshow.ccfii.org", mocks.relay), { ...options, headers: { Host: "freeshow.ccfii.org" } })
            mocks.hosts.push(this)
        }
    }
    return { ...original, default: LocalHost }
})
vi.mock("electron", () => ({ ipcMain: { on: (id: string, fn: any) => mocks.ipc.set(id, fn) } }))
vi.mock("./index", () => ({ toApp: mocks.toApp }))
vi.mock("./data/bonjour", () => ({ publishPort: vi.fn(), unpublishPorts: vi.fn() }))
vi.mock("./output/OutputHelper", () => ({ OutputHelper: { getOutput: mocks.getOutput } }))
vi.mock("./capture/CaptureHelper", () => ({ CaptureHelper: { captureBase64Frame: () => Promise.resolve("picture") } }))

import { closeServers, getConnections, getStageStreamSubscriberIds, internetConnect, startServers, toServer, toStageStreamSubscribers } from "./servers"
import { InternetConnect } from "./internetConnect"

const origin = "https://freeshow.ccfii.org"
const apps: Clients[] = ["REMOTE", "STAGE", "CONTROLLER", "OUTPUT_STREAM"]
const sockets: WebSocket[] = []
const directory = mkdtempSync(join(tmpdir(), "freeshow-relay-"))
const ports: Record<string, number> = {}
let relay: ReturnType<typeof createRelay>
const config = () => ({ ports, disabled: Object.fromEntries(Object.keys(ports).map((id) => [id, false])), max: 3, data: {} })

async function listen(server: ReturnType<typeof createServer>) {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    return (server.address() as { port: number }).port
}

async function start(app: Clients, duration?: InternetDuration) {
    expect(internetConnect({ app, action: "start", duration }).state).toBe("connecting")
    await vi.waitFor(() => expect(internetConnect({ app, action: "status" }).state).toBe("live"))
    return internetConnect({ app, action: "status" }).url!
}

async function client(url: string) {
    const target = new URL(url)
    const ws = new WebSocket(mocks.relay + "/join" + target.pathname.slice(0, -1), { origin, headers: { Host: target.host } })
    sockets.push(ws)
    const messages: any[] = []
    let controlWindow = ""
    let sequence = 0
    ws.on("message", (data) => {
        const packet = JSON.parse(data.toString())
        if (packet?.controlWindow) controlWindow = packet.controlWindow
        else messages.push(packet)
    })
    await once(ws, "open")
    ws.send(target.hash.slice(1))
    await vi.waitFor(() => expect(messages.length || ws.readyState === WebSocket.CLOSED).toBeTruthy())
    return {
        ws,
        messages,
        get controlWindow() {
            return controlWindow
        },
        send: (channel: string, data: any = null) => ws.send(JSON.stringify({ channel, data, id: "forged", api: "run_action", send: true, controlWindow, sequence: ++sequence }))
    }
}

function last(app: Clients, channel: string): Message | undefined {
    return mocks.toApp.mock.calls.filter(([id, msg]) => id === app && msg.channel === channel).at(-1)?.[1]
}

function publish(app: Clients, channel: string, data: any, id?: string) {
    mocks.ipc.get(app)!({}, { channel, data, id })
}

beforeAll(async () => {
    for (const app of apps) {
        const id = app.toLowerCase()
        mkdirSync(join(directory, id))
        for (const file of ["client.js", "styles.css", "ccfii-logo.png", "ccfii-icon.png", "index.html"]) writeFileSync(join(directory, id, file), "<head></head><script>register()</script>")
        const server = createServer()
        ports[id] = await listen(server)
        await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    relay = createRelay({ directory })
    mocks.relay = "ws://127.0.0.1:" + (await listen(relay.server))
})

afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.terminate())
    await closeServers()
    mocks.calls.length = 0
    mocks.hosts.length = 0
    mocks.toApp.mockClear()
})
afterAll(() => {
    relay.close()
    rmSync(directory, { recursive: true })
})

describe("off-LAN Connect", () => {
    it("defaults all four apps to LAN, then shares until stopped and revokes every invite on shutdown", async () => {
        await startServers(config())
        for (const app of apps) expect(internetConnect({ app, action: "status" }).state).toBe("off")
        expect(mocks.calls).toHaveLength(0)
        const urls = await Promise.all(apps.map((app) => start(app)))
        const viewers = await Promise.all(urls.map(client))
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 3600000)
        try {
            for (const [index, app] of apps.entries()) {
                expect(mocks.calls).toContain(`wss://freeshow.ccfii.org/host/${app.toLowerCase()}?duration=until-stopped`)
                const status = internetConnect({ app, action: "extend" })
                expect(status).toMatchObject({ state: "live", duration: "until-stopped", url: urls[index], viewers: 1 })
                expect(status.expiresAt).toBeUndefined()
                expect(status.extending).toBeFalsy()
            }
            viewers[0].send("PASSWORD")
            await vi.waitFor(() => expect(last("REMOTE", "PASSWORD")).toBeDefined())
        } finally {
            clock.mockRestore()
        }
        await closeServers()
        await vi.waitFor(() => expect(viewers.every(({ ws }) => ws.readyState === WebSocket.CLOSED)).toBe(true))
        for (const url of urls) expect((await client(url)).ws.readyState).toBe(WebSocket.CLOSED)
    })

    it("keeps the legacy four-hour route and rejects unknown, duplicate, browser-host and viewer durations", async () => {
        const headers = { Host: "freeshow.ccfii.org" }
        const before = Date.now()
        const legacy = new WebSocket(mocks.relay + "/host/remote", { headers })
        sockets.push(legacy)
        const [registration] = await once(legacy, "message")
        const { expires } = JSON.parse(registration.toString())
        expect(expires).toBeGreaterThanOrEqual(before + 4 * 3600000)
        expect(expires).toBeLessThanOrEqual(Date.now() + 4 * 3600000)
        for (const path of ["/host/remote?duration=0", "/host/remote?duration=2", "/host/remote?duration=1&duration=24", "/join/remote?duration=4", "/host/stage?duration=until-stopped"]) {
            const browser = path.startsWith("/join") || path.includes("stage")
            const denied = new WebSocket(mocks.relay + path, { headers, origin: browser ? origin : undefined })
            await once(denied, "error")
        }
    })

    it("fails closed if the relay did not confirm the requested duration", async () => {
        await startServers(config())
        const app = "STAGE"
        const invite = "x".repeat(43)
        for (const registration of [
            { invite, expires: Date.now() + 4 * 3600000 },
            { invite, duration: "until-stopped", expires: 1 },
            { invite, duration: "4", expires: null }
        ]) {
            const duration = registration.duration === "4" ? 4 : "until-stopped"
            internetConnect({ app, action: "start", duration })
            mocks.hosts.at(-1)!.emit("message", Buffer.from(JSON.stringify(registration)))
            expect(internetConnect({ app, action: "status" })).toEqual({ state: "error", viewers: 0 })
        }
    })

    it("adds the selected interval only after confirmation for each timed duration, including beyond a single Node timer", async () => {
        await startServers(config())
        const app = "STAGE"
        const status = () => internetConnect({ app, action: "status" })
        for (const duration of [1, 4, 8, 12, 24] as const) {
            const before = Date.now()
            const url = await start(app, duration)
            const interval = duration * 3600000
            let deadline = status().expiresAt!
            expect(deadline).toBeGreaterThanOrEqual(before + interval)
            expect(deadline).toBeLessThanOrEqual(Date.now() + interval)
            expect(internetConnect({ app, action: "start", duration: 2 as InternetDuration }).url).toBe(url)
            for (let n = 0; n < (duration === 24 ? 25 : 1); n++) {
                const pending = internetConnect({ app, action: "extend" })
                expect(pending).toMatchObject({ url, duration, expiresAt: deadline, extending: true })
                internetConnect({ app, action: "extend" })
                deadline += interval
                await vi.waitFor(() => expect(status()).toMatchObject({ url, duration, expiresAt: deadline, extending: false }), { interval: 5 })
            }
        }
        const finalUrl = status().url!
        expect((await client(finalUrl)).ws.readyState).toBe(WebSocket.OPEN)
        mocks.hosts.at(-1)!.terminate()
        await vi.waitFor(() => expect(status()).toMatchObject({ state: "error", viewers: 0 }))
        expect((await client(finalUrl)).ws.readyState).toBe(WebSocket.CLOSED)
    })

    it("leaves the original expiry in place on lost confirmation and ignores stale or unsolicited confirmations", async () => {
        await startServers(config())
        const app = "STAGE"
        const status = () => internetConnect({ app, action: "status" })
        const url = await start(app, 1)
        const viewer = await client(url)
        const previous = status().expiresAt!
        const socket = mocks.hosts.at(-1)!
        const listener = socket.listeners("message")[0] as (bytes: Buffer) => void
        socket.off("message", listener)
        const confirmation = once(socket, "message")
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
        let ack: Buffer
        try {
            internetConnect({ app, action: "extend" })
            ;[ack] = await confirmation
            socket.on("message", listener)
            socket.emit("message", Buffer.from(JSON.stringify({ extended: previous, expires: previous + 24 * 3600000 })))
            expect(status()).toMatchObject({ expiresAt: previous, extending: true })
            vi.advanceTimersByTime(10000)
            socket.emit("message", ack)
            expect(status()).toMatchObject({ expiresAt: previous, extending: false, extensionFailed: true })
        } finally {
            vi.useRealTimers()
        }
        internetConnect({ app, action: "extend" })
        await vi.waitFor(() => expect(status()).toMatchObject({ url, expiresAt: previous + 3600000, extending: false, extensionFailed: false }))
        socket.emit("message", ack)
        expect(status().expiresAt).toBe(previous + 3600000)
        const replacement = await start(app, 1)
        const next = status()
        socket.emit("message", ack)
        expect(status()).toEqual(next)
        expect(replacement).not.toBe(url)
        await vi.waitFor(() => expect(viewer.ws.readyState).toBe(WebSocket.CLOSED))
        expect((await client(url)).ws.readyState).toBe(WebSocket.CLOSED)
    })

    it("rejects expired desktop traffic and a pending extension even if the expiry timer has not fired", async () => {
        await startServers(config())
        const app = "REMOTE"
        const url = await start(app, 1)
        const viewer = await client(url)
        const socket = mocks.hosts.at(-1)!
        const deadline = internetConnect({ app, action: "status" }).expiresAt!
        const sent = vi.spyOn(socket, "send").mockImplementation(() => {})
        internetConnect({ app, action: "extend" })
        expect(sent).toHaveBeenCalledOnce()
        const clock = vi.spyOn(Date, "now").mockReturnValue(deadline)
        try {
            publish(app, "PASSWORD", { password: true }, last(app, "CONNECTION")!.id)
            expect(sent).toHaveBeenCalledOnce()
            socket.emit("message", Buffer.from(JSON.stringify({ extended: deadline, expires: deadline + 3600000 })))
            socket.emit("message", Buffer.from(JSON.stringify([1, "message", { channel: "PASSWORD" }])))
            expect(last(app, "PASSWORD")).toBeUndefined()
            expect(internetConnect({ app, action: "extend" })).toMatchObject({ state: "expired", viewers: 0 })
        } finally {
            clock.mockRestore()
            sent.mockRestore()
        }
        await vi.waitFor(() => expect(viewer.ws.readyState).toBe(WebSocket.CLOSED))
        expect((await client(url)).ws.readyState).toBe(WebSocket.CLOSED)
    })

    it.each(["host", "viewer", "extend"])("blocks %s traffic at the relay deadline even when its timer runs late", async (direction) => {
        const headers = { Host: "freeshow.ccfii.org" }
        const host = new WebSocket(mocks.relay + "/host/stage?duration=1", { headers })
        sockets.push(host)
        const [registration] = await once(host, "message")
        const { invite, expires } = JSON.parse(registration.toString())
        const viewer = new WebSocket(mocks.relay + "/join/stage", { headers, origin })
        sockets.push(viewer)
        await once(viewer, "open")
        const joined = once(host, "message")
        viewer.send(invite)
        const [id] = JSON.parse((await joined)[0].toString())
        const traffic: unknown[] = []
        viewer.on("message", (packet) => traffic.push(packet))
        host.on("message", (packet) => {
            if (JSON.parse(packet.toString())[1] !== "leave") traffic.push(packet)
        })
        const clock = vi.spyOn(Date, "now").mockReturnValue(expires)
        try {
            expect((await client(`${origin}/stage/#${invite}`)).ws.readyState).toBe(WebSocket.CLOSED)
            const closed = once(viewer, "close")
            if (direction === "viewer") viewer.send(JSON.stringify({ channel: "LAYOUTS" }))
            else host.send(JSON.stringify(direction === "host" ? [id, "late"] : { extend: expires }))
            await closed
            expect(traffic).toEqual([])
        } finally {
            clock.mockRestore()
        }
    })

    it("keeps LAN-only startup local, scopes Remote before sign-in and leaves the LAN working after stop", async () => {
        await startServers(config())
        const lan = io("http://127.0.0.1:" + ports.remote, { transports: ["websocket"], reconnection: false })
        try {
            await new Promise<void>((resolve) => lan.once("connect", resolve))
            expect(internetConnect({ app: "REMOTE", action: "status" }).state).toBe("off")
            expect(mocks.calls).toHaveLength(0)
            const url = await start("REMOTE")
            expect(url).toMatch(/^https:\/\/freeshow\.ccfii\.org\/remote\/#[-_a-zA-Z0-9]{43}$/)
            expect((await client(url.replace("remote", "stage"))).ws.readyState).toBe(WebSocket.CLOSED)
            expect((await client(url.slice(0, -3) + "...")).ws.readyState).toBe(WebSocket.CLOSED)
            const remote = await client(url)
            const id = last("REMOTE", "CONNECTION")!.id
            expect(id).toMatch(/^internet-/)
            expect(getConnections("REMOTE")).toBe(2)
            publish("REMOTE", "SHOWS", "hidden")
            publish("REMOTE", "ACCESS", null, lan.id)
            publish("REMOTE", "PPT_IMAGES", "hidden", id)
            remote.send("API:next_slide")
            remote.send("PASSWORD")
            await vi.waitFor(() => expect(last("REMOTE", "PASSWORD")).toEqual({ id, channel: "PASSWORD", data: null }))
            expect(last("REMOTE", "API:next_slide")).toBeUndefined()
            publish("REMOTE", "PASSWORD", { password: true }, id)
            await vi.waitFor(() => expect(remote.messages).toEqual(["ready", { channel: "PASSWORD", data: { password: true } }]))
            remote.send("ACCESS", "sample")
            await vi.waitFor(() => expect(last("REMOTE", "ACCESS")?.data).toBe("sample"))
            publish("REMOTE", "ACCESS", null, id)
            publish("REMOTE", "SHOWS", "visible")
            await vi.waitFor(() => expect(remote.messages.at(-1)?.data).toBe("visible"))
            remote.send("API:run_action", { id: "a" })
            remote.send("OUTPUT_FRAME", { outputId: "a" })
            remote.send("API:next_slide", { other: "dropped" })
            await vi.waitFor(() => expect(last("REMOTE", "API:next_slide")).toEqual({ channel: "API:next_slide", data: null, id, internetDeadline: expect.any(Number) }))
            expect(last("REMOTE", "API:run_action")).toBeUndefined()
            expect(mocks.getOutput).not.toHaveBeenCalled()
            internetConnect({ app: "REMOTE", action: "stop" })
            await vi.waitFor(() => expect(remote.ws.readyState).toBe(WebSocket.CLOSED))
            expect((await client(url)).ws.readyState).toBe(WebSocket.CLOSED)
            expect(getConnections("REMOTE")).toBe(1)
            lan.emit("REMOTE", { channel: "PASSWORD" })
            await vi.waitFor(() => expect(last("REMOTE", "PASSWORD")?.id).toBe(lan.id))
        } finally {
            lan.disconnect()
        }
    })

    it("rejects expired, unbound and replayed commands on open sockets while accepting fresh controls", async () => {
        await startServers(config())
        const url = await start("CONTROLLER")
        const viewer = await client(url)
        const other = await client(url)
        const remote = await client(await start("REMOTE"))
        publish("REMOTE", "ACCESS", null, last("REMOTE", "CONNECTION")!.id)
        const initial = viewer.controlWindow
        expect(initial).toBeTruthy()
        expect(initial).not.toEqual(other.controlWindow)
        const dispatch = (sequence: number, controlWindow: string, action = "clear") => viewer.ws.send(JSON.stringify({ channel: "ACTION", data: { id: action }, sequence, controlWindow, internetDeadline: Number.MAX_SAFE_INTEGER }))
        viewer.ws.send(JSON.stringify({ channel: "ACTION", data: { id: "next" } }))
        dispatch(1, other.controlWindow)
        dispatch(0, initial)
        dispatch(1.5, initial)
        dispatch(2, initial, "next")
        dispatch(2, initial)
        dispatch(1, initial)
        await vi.waitFor(() => expect(last("CONTROLLER", "ACTION")?.data.id).toBe("next"))
        expect(last("CONTROLLER", "ACTION")!.internetDeadline).toBeLessThanOrEqual(Date.now() + 2000)

        const delayedRemote = JSON.stringify({ channel: "API:clear_all", controlWindow: remote.controlWindow, sequence: 1 })
        await new Promise((resolve) => setTimeout(resolve, 2100))
        expect(viewer.controlWindow).not.toEqual(initial)
        dispatch(3, initial)
        dispatch(2, viewer.controlWindow)
        dispatch(4, viewer.controlWindow, "previous")
        remote.ws.send(delayedRemote)
        for (const [channel, data] of [
            ["OUT", "clear"],
            ["MEDIA_PLAY", { requestId: "x", path: "sample" }],
            ["API:next_slide", null]
        ])
            remote.ws.send(JSON.stringify({ channel, data }))
        remote.send("API:next_slide")
        await vi.waitFor(() => expect(last("CONTROLLER", "ACTION")?.data.id).toBe("previous"))
        await vi.waitFor(() => expect(last("REMOTE", "API:next_slide")).toBeDefined())
        expect(mocks.toApp.mock.calls.filter(([, msg]) => msg.channel === "ACTION").map(([, msg]) => msg.data.id)).toEqual(["next", "previous"])
        expect(mocks.toApp.mock.calls.filter(([, msg]) => msg.channel === "API:next_slide")).toHaveLength(1)
        for (const channel of ["OUT", "MEDIA_PLAY", "API:clear_all"]) expect(last("REMOTE", channel)).toBeUndefined()
    })

    it("requires a targeted Stage layout grant and renews identity when selecting a different layout", async () => {
        await startServers(config())
        const viewer = await client(await start("STAGE"))
        const id = last("STAGE", "CONNECTION")!.id
        viewer.send("RUN_ACTION", { id: "x" })
        viewer.send("STREAM_SUBSCRIBE", { outputId: "projector" })
        viewer.send("OUT")
        viewer.send("LAYOUT", { id: "one", password: "wrong" })
        await vi.waitFor(() => expect(last("STAGE", "LAYOUT")).toBeDefined())
        publish("STAGE", "OUT", { id: "projector" })
        publish("STAGE", "LAYOUT", { id: "one" }, id)
        publish("STAGE", "ERROR", "wrongPass", id)
        await vi.waitFor(() => expect(viewer.messages).toEqual(["ready", { channel: "ERROR", data: "wrongPass" }]))
        expect(getStageStreamSubscriberIds()).toEqual([])
        expect(last("STAGE", "OUT")).toBeUndefined()
        viewer.send("LAYOUT", { id: "one", password: "sample" })
        await vi.waitFor(() => expect(last("STAGE", "LAYOUT")?.data.password).toBe("sample"))
        publish("STAGE", "INTERNET_LAYOUT", { layout: "one", output: "projector", mirrors: ["projector"] }, id)
        publish("STAGE", "LAYOUT", { id: "one" }, id)
        publish("STAGE", "SHOW_DATA", "unrelated")
        publish("STAGE", "OUT", { id: "other" }, id)
        viewer.send("RUN_ACTION", { id: "x" })
        viewer.send("API:next_slide")
        viewer.send("STREAM_SUBSCRIBE", { outputId: "other" })
        viewer.send("OUT", { id: "other" })
        viewer.send("SHOW_DATA")
        await vi.waitFor(() => expect(last("STAGE", "SHOW_DATA")).toBeDefined())
        expect(getStageStreamSubscriberIds()).toEqual([])
        for (const key of ["RUN_ACTION", "API:next_slide", "OUT"]) expect(last("STAGE", key)).toBeUndefined()
        viewer.send("STREAM_SUBSCRIBE", { outputId: "projector" })
        await vi.waitFor(() => expect(getStageStreamSubscriberIds()).toEqual([id]))
        for (const output of ["other", "projector"]) toStageStreamSubscribers({ channel: "STREAM_FRAME", data: { id: output, jpeg: Buffer.from("test") } })
        await vi.waitFor(() =>
            expect(viewer.messages.slice(2)).toEqual([
                { channel: "LAYOUT", data: { id: "one" } },
                { channel: "STREAM_FRAME", data: { id: "projector", jpeg: "dGVzdA==" } }
            ])
        )
        viewer.send("LAYOUT", { id: "two" })
        await vi.waitFor(() => expect(getStageStreamSubscriberIds()).toEqual([]))
        const nextId = last("STAGE", "LAYOUT")!.id
        expect(nextId).not.toBe(id)
        publish("STAGE", "PPT_STATE", "old", id)
        publish("STAGE", "SHOW_DATA", "old", nextId)
        publish("STAGE", "ERROR", "wrongPass", nextId)
        await vi.waitFor(() => expect(viewer.messages.at(-1)?.data).toBe("wrongPass"))
        expect(viewer.messages).toHaveLength(5)
        publish("STAGE", "INTERNET_RESET", null)
        await vi.waitFor(() => expect(viewer.ws.readyState).toBe(WebSocket.CLOSED))
    })

    it("sends only Stage display fields on layout entry, refresh and live updates without changing LAN output", async () => {
        await startServers(config())
        const lan = io("http://127.0.0.1:" + ports.stage, { transports: ["websocket"], reconnection: false })
        try {
            await new Promise<void>((resolve) => lan.once("connect", resolve))
            const viewer = await client(await start("STAGE"))
            const id = last("STAGE", "CONNECTION")!.id
            viewer.send("LAYOUT", { id: "one" })
            await vi.waitFor(() => expect(last("STAGE", "LAYOUT")?.id).toBe(id))
            publish("STAGE", "INTERNET_LAYOUT", { layout: "one", output: "projector", mirrors: [] }, id)

            const output = {
                id: "projector",
                name: "private-output-name",
                webrtcData: { url: "https://private-webrtc.invalid", token: "private-webrtc-token" },
                rtmpData: { destinations: [{ id: "live", enabled: true, url: "rtmps://private-current.invalid", key: "private-current-key" }], url: "rtmp://private-legacy.invalid", key: "private-legacy-key" },
                out: { background: { path: "private-path" }, slide: { id: "show", layout: "intro", index: 0, settings: { unused: "private-setting" } } }
            }
            const original = structuredClone(output)
            publish("STAGE", "OUT", output, id)
            publish("STAGE", "LAYOUT", { id: "one" }, id)
            await vi.waitFor(() => expect(viewer.messages.at(-1)?.channel).toBe("LAYOUT"))
            expect(viewer.messages[1]).toEqual({ channel: "OUT", data: { id: "projector", out: { slide: { id: "show", layout: "intro", index: 0 } } } })

            viewer.send("OUT")
            await vi.waitFor(() => expect(last("STAGE", "OUT")?.id).toBe(id))
            const deck = { id: "deck", type: "ppt", index: 1, itemClickReveal: true, revealCount: 2 }
            const slide = { ...deck, launchToken: "private-launch", screen: { id: "private-screen" } }
            publish("STAGE", "OUT", { ...output, out: { slide } }, id)
            publish("STAGE", "OUT_SLIDE_CACHE", { projector: slide, other: { id: "private-other" } }, id)
            publish("STAGE", "OUT", { ...output, out: { slide: null } }, id)
            const scripture = { id: "temp", tempItems: [{ lines: [] }], previousSlides: [[]], nextSlides: [[]] }
            publish("STAGE", "OUT", { ...output, out: { slide: scripture } }, id)

            const local = new Promise<Message>((resolve) => lan.once("STAGE", resolve))
            publish("STAGE", "OUT", output)
            expect((await local).data).toEqual(original)
            publish("STAGE", "OUT", { ...output, out: undefined }, id)
            await vi.waitFor(() => expect(viewer.messages).toHaveLength(8))
            expect(viewer.messages.slice(3)).toEqual([
                { channel: "OUT", data: { id: "projector", out: { slide: deck } } },
                { channel: "OUT_SLIDE_CACHE", data: { projector: deck } },
                { channel: "OUT", data: { id: "projector", out: { slide: null } } },
                { channel: "OUT", data: { id: "projector", out: { slide: scripture } } },
                { channel: "OUT", data: { id: "projector", out: { slide: null } } }
            ])
            expect(JSON.stringify(viewer.messages)).not.toMatch(/private-|webrtcData|rtmpData/)
        } finally {
            lan.disconnect()
        }
    })

    it("binds controller actions and captures to the presenter and limits concurrent viewers", async () => {
        await startServers({ ...config(), max: 1 })
        const url = await start("CONTROLLER")
        const controller = await client(url)
        expect((await client(url)).ws.readyState).toBe(WebSocket.CLOSED)
        const id = last("CONTROLLER", "CONNECTION")!.id
        mocks.getOutput.mockReturnValue({ window: { isDestroyed: () => false, getBounds: () => ({ width: 3, height: 2 }) } })
        controller.send("OUTPUT_FRAME", { outputId: "other" })
        controller.send("ACTION", { id: "run_action" })
        controller.send("API:next_slide")
        controller.send("PRESENTER_SUBSCRIBE")
        await vi.waitFor(() => expect(last("CONTROLLER", "PRESENTER_SUBSCRIBE")).toBeDefined())
        expect(last("CONTROLLER", "ACTION")).toBeUndefined()
        expect(last("CONTROLLER", "API:next_slide")).toBeUndefined()
        publish("CONTROLLER", "PRESENTER_STATE", { outputId: "screen" }, id)
        controller.send("OUTPUT_FRAME", { outputId: "other" })
        controller.send("OUTPUT_FRAME", { outputId: "screen" })
        controller.send("ACTION", { id: "next" })
        await vi.waitFor(() => expect(controller.messages.at(-1)?.data.frame).toBe("picture"))
        expect(last("CONTROLLER", "ACTION")?.data.id).toBe("next")
        expect(mocks.getOutput.mock.calls).toEqual([["screen"]])
        controller.send("PRESENTER_UNSUBSCRIBE")
        await vi.waitFor(() => expect(last("CONTROLLER", "PRESENTER_UNSUBSCRIBE")).toBeDefined())
        publish("CONTROLLER", "PRESENTER_STATE", { outputId: "other" }, id)
        controller.send("OUTPUT_FRAME", { outputId: "other" })
        controller.send("ACTION", { id: "clear" })
        await vi.waitFor(() => expect(last("CONTROLLER", "ACTION")?.data.id).toBe("clear"))
        expect(mocks.getOutput.mock.calls).toEqual([["screen"]])
        const newUrl = await start("CONTROLLER")
        expect(newUrl).not.toBe(url)
        expect((await client(url)).ws.readyState).toBe(WebSocket.CLOSED)
        await vi.waitFor(() => expect(controller.ws.readyState).toBe(WebSocket.CLOSED))
    })

    it("sends bounded Output pictures independently of LAN acknowledgements and cannot receive controls", async () => {
        await startServers({ ...config(), data: { output_stream: { outputId: "out" } } })
        const output = await client(await start("OUTPUT_STREAM"))
        output.send("API:next_slide")
        output.send("STREAM_DONE", { id: "other" })
        const encode = vi.fn(() => Buffer.from("jpeg"))
        toServer("OUTPUT_STREAM", { channel: "STREAM", data: { id: "other" } }, encode)
        expect(encode).not.toHaveBeenCalled()
        for (let n = 0; n < 5; n++) toServer("OUTPUT_STREAM", { channel: "STREAM", data: { id: "out" } }, encode)
        await vi.waitFor(() => expect(output.messages[1]?.data.jpeg).toBe("anBlZw=="))
        expect(encode).toHaveBeenCalledTimes(1)
        expect(last("OUTPUT_STREAM", "API:next_slide")).toBeUndefined()
        await startServers({ ...config(), disabled: { ...config().disabled, output_stream: true } })
        expect(internetConnect({ app: "OUTPUT_STREAM", action: "start" }).state).toBe("unavailable")
        await vi.waitFor(() => expect(output.ws.readyState).toBe(WebSocket.CLOSED))
    })

    it("never uses an occupied listener and invalidates a link on restart or port reassignment", async () => {
        const received = vi.fn()
        const other = createServer(received)
        const port = await listen(other)
        try {
            await startServers({ ...config(), ports: { ...ports, remote: port } })
            expect(internetConnect({ app: "REMOTE", action: "start" }).state).toBe("unavailable")
            expect(mocks.calls).toHaveLength(0)
            await startServers(config())
            const viewer = await client(await start("REMOTE"))
            await startServers({ ...config(), ports: { ...ports, remote: port } })
            await vi.waitFor(() => expect(viewer.ws.readyState).toBe(WebSocket.CLOSED))
            expect(received).not.toHaveBeenCalled()
        } finally {
            other.close()
        }
    })

    it("keeps both directions live across the old deadline, isolates PCs and expires the extended room", async () => {
        const hourMs = 1200
        const short = createRelay({ directory, hourMs })
        const original = mocks.relay
        mocks.relay = "ws://127.0.0.1:" + (await listen(short.server))
        const desktop = () => ({ active: () => true, join: vi.fn(() => true), leave: vi.fn(), receive: vi.fn() })
        const a = desktop()
        const b = desktop()
        const hosts = [new InternetConnect("CONTROLLER", a, hourMs), new InternetConnect("CONTROLLER", b, hourMs)]
        try {
            const denied = new WebSocket(mocks.relay + "/join/controller", { headers: { Host: "freeshow.ccfii.org" }, origin: "https://unrelated.invalid" })
            await once(denied, "error")
            const base = mocks.relay.replace("ws:", "http:")
            for (const path of ["/socket.io/?transport=polling", "/api", "/controller/../servers.js", "/cam/", "/remote/client.js.map"]) expect((await fetch(base + path)).status).toBe(404)
            hosts.forEach((host) => host.start(1))
            await vi.waitFor(() => expect(hosts.every((host) => host.current.url)).toBe(true))
            const expiring = hosts[0].current.url!
            const originalDeadline = hosts[0].current.expiresAt!
            const viewer = await client(expiring)
            const other = await client(hosts[1].current.url!)
            other.ws.send(JSON.stringify({ extend: hosts[1].current.expiresAt }))
            other.send("INTERNET_CONNECT", { action: "extend" })
            viewer.send("PRESENTER_SUBSCRIBE")
            await vi.waitFor(() => expect(a.receive).toHaveBeenCalledOnce())
            const id = a.receive.mock.calls[0][0].id
            hosts[0].extend()
            await vi.waitFor(() => expect(hosts[0].current.expiresAt).toBe(originalDeadline + hourMs))
            await vi.waitFor(() => expect(other.ws.readyState).toBe(WebSocket.CLOSED), { timeout: 2000 })
            expect(b.receive).not.toHaveBeenCalled()
            expect(b.leave).toHaveBeenCalledOnce()
            expect(Date.now()).toBeGreaterThanOrEqual(originalDeadline)
            expect(hosts[0].current).toMatchObject({ url: expiring, state: "live", viewers: 1 })
            expect(a.join).toHaveBeenCalledOnce()
            expect(a.leave).not.toHaveBeenCalled()
            viewer.send("ACTION", { id: "next" })
            hosts[0].publish({ channel: "PRESENTER_STATE", id, data: { outputId: "screen" } })
            await vi.waitFor(() => expect(a.receive).toHaveBeenLastCalledWith(expect.objectContaining({ id, channel: "ACTION" })))
            await vi.waitFor(() => expect(viewer.messages.at(-1)?.channel).toBe("PRESENTER_STATE"))
            const later = await client(expiring)
            expect(later.ws.readyState).toBe(WebSocket.OPEN)
            await vi.waitFor(() => expect(viewer.ws.readyState).toBe(WebSocket.CLOSED), { timeout: 2500 })
            await vi.waitFor(() => expect(later.ws.readyState).toBe(WebSocket.CLOSED))
            expect(a.leave).toHaveBeenCalledTimes(2)
            expect(hosts[0].current).toMatchObject({ state: "expired", viewers: 0 })
            expect((await client(expiring)).ws.readyState).toBe(WebSocket.CLOSED)
        } finally {
            hosts.forEach((host) => host.stop())
            mocks.relay = original
            short.close()
        }
    })
})
