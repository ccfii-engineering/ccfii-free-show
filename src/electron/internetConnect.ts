import { randomUUID } from "node:crypto"
import WebSocket from "ws"
import type { Clients, InternetStatus, Message } from "../types/Socket"
import { InternetPeer } from "./internetPolicy"

const origin = "https://freeshow.ccfii.org"
const maxDuration = 4 * 60 * 60 * 1000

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
    private watchdog?: NodeJS.Timeout
    private refreshWindows?: NodeJS.Timeout
    private peers = new Map<number, InternetPeer>()
    private status: InternetStatus = { state: "off" }
    private attempts: number[] = []
    private lastFrame = 0

    constructor(
        private app: Clients,
        private desktop: Desktop
    ) {}

    get current(): InternetStatus {
        return { ...this.status, viewers: this.peers.size }
    }

    start() {
        this.stop()
        if (!this.desktop.active()) {
            this.status = { state: "unavailable" }
            return
        }
        this.status = { state: "connecting" }
        const socket = new WebSocket(`${origin.replace("https:", "wss:")}/host/${this.app.toLowerCase()}`, { perMessageDeflate: false, maxPayload: 65536, handshakeTimeout: 10000 })
        this.socket = socket
        const fail = () => {
            if (this.socket === socket) this.stop("error")
        }
        this.timer = setTimeout(fail, 12000)
        socket.on("error", fail)
        socket.on("close", fail)
        socket.on("ping", () => {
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
                    if (typeof invite !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(invite) || !Number.isSafeInteger(expires) || expires <= Date.now()) return fail()
                    const expiresAt = Math.min(expires, Date.now() + maxDuration)
                    this.status = { state: "live", url: `${origin}/${this.app.toLowerCase()}/#${invite}`, expiresAt }
                    clearTimeout(this.timer)
                    this.timer = setTimeout(() => this.stop("expired"), expiresAt - Date.now())
                    this.watchdog = setTimeout(fail, 35000)
                    return
                }
                if (Date.now() >= this.status.expiresAt!) return this.stop("expired")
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

    stop(state: InternetStatus["state"] = "off") {
        const socket = this.socket
        this.socket = undefined
        this.status = { state }
        clearTimeout(this.timer)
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
        const socket = this.socket
        if (!socket || socket.readyState !== WebSocket.OPEN || !this.desktop.active()) return
        if (socket.bufferedAmount > 2 * 1024 * 1024) return this.stop("error")
        try {
            const packet = JSON.stringify([peerNumber, message])
            if (Buffer.byteLength(packet) <= 12 * 1024 * 1024) socket.send(packet)
        } catch {
            this.stop("error")
        }
    }

    publish(message: Message) {
        if (!message || this.status.state !== "live" || Date.now() >= this.status.expiresAt!) return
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
