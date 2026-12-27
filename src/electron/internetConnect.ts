import { randomUUID } from "node:crypto"
import WebSocket from "ws"
import { internetDurations, type Clients, type InternetDuration, type InternetStatus, type Message } from "../types/Socket"
import { InternetPeer } from "./internetPolicy"

const origin = "https://freeshow.ccfii.org"

interface Desktop {
    active: () => boolean
    join: (id: string) => boolean
    leave: (id: string) => void
    receive: (msg: Message) => void
}

// One outgoing connection per shared app. The listener is used as proof of
// ownership and availability only. No local TCP destination is ever dialled.
export class InternetConnect {
    private socket?: WebSocket
    private timer?: NodeJS.Timeout
    private extensionTimer?: NodeJS.Timeout
    private relayExpires?: number
    private watchdog?: NodeJS.Timeout
    private refreshWindows?: NodeJS.Timeout
    private peers = new Map<number, InternetPeer>()
    private status: InternetStatus = { state: "off" }
    private attempts: number[] = []
    private lastFrame = 0

    constructor(
        private app: Clients,
        private desktop: Desktop,
        private hourMs = 3600000
    ) {}

    get current(): InternetStatus {
        if (this.expired) this.stop("expired")
        return { ...this.status, viewers: this.peers.size }
    }

    private get expired() {
        return this.status.expiresAt !== undefined && Date.now() >= this.status.expiresAt
    }

    private scheduleExpiry() {
        clearTimeout(this.timer)
        if (this.status.expiresAt === undefined) return
        const remaining = this.status.expiresAt - Date.now()
        if (remaining <= 0) return this.stop("expired")
        this.timer = setTimeout(() => this.scheduleExpiry(), Math.min(remaining, 2147483647))
    }

    start(duration: InternetDuration = "until-stopped") {
        if (!internetDurations.includes(duration)) return
        this.stop()
        if (!this.desktop.active()) {
            this.status = { state: "unavailable" }
            return
        }
        this.status = { state: "connecting", duration }
        const socket = new WebSocket(`${origin.replace("https:", "wss:")}/host/${this.app.toLowerCase()}?duration=${duration}`, { perMessageDeflate: false, maxPayload: 65536, handshakeTimeout: 10000 })
        this.socket = socket
        const fail = () => {
            if (this.socket === socket) this.stop(this.expired ? "expired" : "error")
        }
        this.timer = setTimeout(fail, 12000)
        socket.on("error", fail)
        socket.on("close", fail)
        socket.on("ping", () => {
            if (socket !== this.socket) return
            clearTimeout(this.watchdog)
            this.watchdog = setTimeout(fail, 35000)
        })
        socket.on("message", (bytes) => {
            if (socket !== this.socket) return
            if (!this.desktop.active()) return fail()
            try {
                const packet = JSON.parse(bytes.toString())
                if (this.status.state === "connecting") {
                    const { invite, expires } = packet
                    if (packet.duration !== String(duration) || typeof invite !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(invite)) return fail()
                    const now = Date.now()
                    if (duration === "until-stopped" ? expires !== null : !Number.isSafeInteger(expires) || expires <= now) return fail()
                    this.relayExpires = expires ?? undefined
                    // Keep a local upper bound even if the relay's clock is ahead of ours.
                    const expiresAt = duration === "until-stopped" ? undefined : Math.min(expires, now + duration * this.hourMs)
                    this.status = { state: "live", url: `${origin}/${this.app.toLowerCase()}/#${invite}`, duration, expiresAt }
                    this.scheduleExpiry()
                    clearTimeout(this.watchdog)
                    this.watchdog = setTimeout(fail, 35000)
                    return
                }
                if (this.expired) return this.stop("expired")
                if (!Array.isArray(packet)) {
                    if (packet?.extended !== undefined) this.confirmExtension(packet.extended, packet.expires)
                    return
                }
                const [peerNumber, action, message] = packet
                if (!Number.isSafeInteger(peerNumber) || peerNumber < 1) return fail()
                if (action === "join") this.join(peerNumber)
                if (action === "leave") this.leave(peerNumber)
                if (action === "message" && message && typeof message.channel === "string") this.receive(peerNumber, message)
            } catch {
                fail()
            }
        })
    }

    extend() {
        const socket = this.socket
        if (!socket || socket.readyState !== WebSocket.OPEN || !this.desktop.active() || this.relayExpires === undefined || this.status.extending) return
        if (this.expired) return this.stop("expired")
        this.status.extending = true
        this.status.extensionFailed = false
        this.extensionTimer = setTimeout(() => {
            this.status.extending = false
            this.status.extensionFailed = true
        }, 10000)
        this.sendPacket({ extend: this.relayExpires })
    }

    private confirmExtension(previous: number, expires: number) {
        const { duration, expiresAt, extending } = this.status
        if (!extending || typeof duration !== "number" || expiresAt === undefined || previous !== this.relayExpires) return
        const interval = duration * this.hourMs
        if (!Number.isSafeInteger(expires) || expires !== previous + interval) return
        clearTimeout(this.extensionTimer)
        this.relayExpires = expires
        this.status.extending = false
        this.status.expiresAt = expiresAt + interval
        this.scheduleExpiry()
    }

    stop(state: InternetStatus["state"] = "off") {
        const socket = this.socket
        this.socket = undefined
        this.relayExpires = undefined
        this.status = { state }
        clearTimeout(this.timer)
        clearTimeout(this.extensionTimer)
        clearTimeout(this.watchdog)
        clearInterval(this.refreshWindows)
        this.refreshWindows = undefined
        socket?.terminate()
        for (const peerNumber of this.peers.keys()) this.leave(peerNumber)
    }

    private join(peerNumber: number, notify = true) {
        if (this.peers.has(peerNumber)) return
        const peer = new InternetPeer("internet-" + randomUUID(), this.app)
        if (this.peers.size >= 10 || !this.desktop.join(peer.id)) return this.send(peerNumber, null)
        this.peers.set(peerNumber, peer)
        if (this.app === "REMOTE" || this.app === "CONTROLLER") {
            this.refreshWindows ??= setInterval(() => {
                for (const [number, viewer] of this.peers) this.send(number, viewer.issueWindow())
            }, 500)
            this.send(peerNumber, peer.issueWindow())
        }
        if (notify) this.send(peerNumber, "ready")
    }

    private leave(peerNumber: number) {
        const peer = this.peers.get(peerNumber)
        if (!peer) return
        this.peers.delete(peerNumber)
        this.desktop.leave(peer.id)
    }

    private receive(peerNumber: number, message: Message) {
        let peer = this.peers.get(peerNumber)
        if (!peer) return
        if (this.app === "STAGE" && message.channel === "LAYOUT" && peer.changingLayout) {
            // Rotate the local identity before another password check. Old
            // subscriptions, async replies and grants cannot follow the viewer.
            this.leave(peerNumber)
            this.join(peerNumber, false)
            peer = this.peers.get(peerNumber)
            if (!peer) return
        }
        const clean = peer.request(message)
        if (!clean) return
        if (clean.channel === "ACCESS" || clean.channel === "LAYOUT") {
            this.attempts = this.attempts.filter((time) => time > Date.now() - 60000)
            if (this.attempts.length >= 20) {
                this.leave(peerNumber)
                this.send(peerNumber, null)
                return
            }
            this.attempts.push(Date.now())
        }
        this.desktop.receive({ ...clean, id: peer.id })
    }

    private send(peerNumber: number, message: unknown) {
        this.sendPacket([peerNumber, message])
    }

    private sendPacket(data: unknown) {
        const socket = this.socket
        if (!socket || socket.readyState !== WebSocket.OPEN || !this.desktop.active()) return
        if (this.expired) return this.stop("expired")
        if (socket.bufferedAmount > 2 * 1024 * 1024) return this.stop("error")
        try {
            const packet = JSON.stringify(data)
            if (Buffer.byteLength(packet) <= 12 * 1024 * 1024) socket.send(packet)
        } catch {
            this.stop("error")
        }
    }

    publish(message: Message) {
        if (!message || this.status.state !== "live" || this.expired) return
        for (const [peerNumber, peer] of this.peers) {
            const reply = peer.reply(message)
            if (reply) this.send(peerNumber, reply)
        }
    }

    // The LAN RGBA/STREAM_DONE flow stays independent of internet viewers.
    frame(id: string, encode: () => Buffer, size?: { width: number; height: number }) {
        if (!this.peers.size || Date.now() - this.lastFrame < 100 || this.socket?.bufferedAmount) return
        this.lastFrame = Date.now()
        this.publish({ channel: "STREAM", data: { id, size, jpeg: encode().toString("base64") } })
    }
}
