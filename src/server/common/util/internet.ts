import type { Resolution } from "../../../types/Settings"
import type { WebSocketLike } from "./webClient"

// Only the relay's static pages carry this marker. The LAN apps always
// use their normal Socket.IO transport, even with a hash in the URL.
export const internet = typeof document !== "undefined" && !!document.querySelector?.('meta[name="freeshow-connect"]')

// Different churches share this origin. Never read or write remembered logins
// on an invitation page, even if a different app previously stored a password.
const memory = new Map<string, string>()
export const loginStorage = {
    getItem: (key: string) => (internet ? memory.get(key) : localStorage.getItem(key)),
    setItem: (key: string, value: string) => (internet ? memory.set(key, value) : localStorage.setItem(key, value)),
    removeItem: (key: string) => (internet ? memory.delete(key) : localStorage.removeItem(key))
}

export function validPreviewSize(size: Resolution | undefined) {
    return [size?.width, size?.height].every((v) => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 16384)
}

export function connectInvitation(event: string): WebSocketLike {
    // Controller reuses a Remote slide component that imports Remote's
    // module-level client. Only the page's own client may redeem its fragment.
    if (location.pathname !== `/${event.toLowerCase()}/`) return { connected: false, on: () => undefined, emit: () => undefined }
    const invite = location.hash.slice(1)
    history.replaceState(null, "", location.pathname)
    const handlers = new Map<string, (...args: any[]) => void>()
    const notice = document.createElement("div")
    notice.setAttribute("role", "status")
    notice.style.cssText = "position:fixed;inset:0;display:grid;place-items:center;background:#171513;color:#f4f1ed;font:18px system-ui;text-align:center;padding:2rem;z-index:2147483647;"
    const show = (text: string) => {
        notice.textContent = text
        document.body.appendChild(notice)
    }
    const closed = "Sharing has ended or this link is unavailable. Ask the operator for a new link."
    let transport: WebSocket
    let retry = 0
    let epoch = 0
    let controlWindow = ""
    let sequence = 0
    const socket = {
        id: "",
        connected: false,
        on: (key: string, listener: (...args: any[]) => void) => handlers.set(key, listener),
        emit: (_: string, msg: object) => {
            if (!socket.connected || transport.readyState !== WebSocket.OPEN) return
            transport.send(JSON.stringify(controlWindow ? { ...msg, controlWindow, sequence: ++sequence } : msg))
        }
    }
    function connect() {
        controlWindow = ""
        sequence = 0
        show(retry ? "Reconnecting to FreeShow…" : "Connecting to FreeShow…")
        transport = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/join/${event.toLowerCase()}`)
        transport.onopen = () => transport.send(invite)
        transport.onmessage = ({ data }) => {
            const message = JSON.parse(data)
            if (typeof message?.controlWindow === "string") {
                controlWindow = message.controlWindow
                return
            }
            if (!socket.connected && message === "ready") {
                if ((event === "REMOTE" || event === "CONTROLLER") && !controlWindow) return transport.close(4001)
                notice.remove()
                retry = 0
                socket.connected = true
                socket.id = "viewer-" + ++epoch
                handlers.get("connect")?.()
                return
            }
            if (!socket.connected || typeof message?.channel !== "string") return
            if (["STREAM_FRAME", "STREAM"].includes(message.channel)) {
                if (typeof message.data?.jpeg !== "string") return
                if (!validPreviewSize(message.data.size)) delete message.data.size
                message.data.jpeg = Uint8Array.from(atob(message.data.jpeg), (c) => c.charCodeAt(0))
            }
            handlers.get(event)?.(message)
        }
        transport.onclose = ({ code }) => {
            const ended = code === 4001 || ++retry > 6
            socket.connected = false
            handlers.get("disconnect")?.(ended ? "io server disconnect" : "transport close")
            if (ended) return show(closed)
            show("Reconnecting to FreeShow…")
            setTimeout(connect, Math.min(1000 * retry, 5000))
        }
    }
    if (/^[A-Za-z0-9_-]{43}$/.test(invite)) connect()
    else show(closed)
    return socket
}
