// A host owns exactly one app and an ephemeral invitation. No persisted rooms,
// nominated destinations, HTTP tunnelling, or routing by untrusted client IDs.
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { WebSocket, WebSocketServer } from "ws"

const root = fileURLToPath(new URL("../build/electron/", import.meta.url))
const apps = ["remote", "controller", "stage", "output_stream"]
const files = { "client.js": "text/javascript", "styles.css": "text/css", "ccfii-icon.png": "image/png", "ccfii-logo.png": "image/png" }
const maxHostBytes = 12 * 1024 * 1024
const maxViewerBytes = 32 * 1024

function budget(count, bytes, interval = 1000) {
    let start = Date.now()
    let requests = 0
    let size = 0
    return (length) => {
        if (Date.now() - start >= interval) {
            requests = size = 0
            start = Date.now()
        }
        size += length
        return ++requests <= count && size <= bytes
    }
}

function send(socket, data) {
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > 2 * 1024 * 1024) return socket.terminate()
    socket.send(JSON.stringify(data))
}

function assets(directory) {
    const routes = new Map()
    for (const app of apps) {
        const html = readFileSync(join(directory, app, "index.html"), "utf8")
            .replace("<head>", '<head><meta name="freeshow-connect" content="1">')
            .replace(/<link [^>]*rel="manifest"[^>]*>/, "")
            .replace(/<script>[\s\S]*?<\/script>/g, "")
        routes.set(`/${app}/`, ["text/html; charset=utf-8", html])
        for (const [file, mime] of Object.entries(files)) routes.set(`/${app}/${file}`, [mime, readFileSync(join(directory, app, file))])
    }
    routes.set("/ccfii-logo.png", routes.get("/remote/ccfii-logo.png"))
    routes.set("/", ["text/plain; charset=utf-8", "FreeShow Connect. Open a current invitation from the presentation computer."])
    routes.set("/healthz", ["text/plain", "ok"])
    return routes
}

function expired(room) {
    return room.expires !== null && Date.now() >= room.expires
}

export function createRelay({ origin = "https://freeshow.ccfii.org", directory = root, hourMs = 3600000 } = {}) {
    const routes = assets(directory)
    const rooms = new Map()
    const attempts = new Map()
    let denied = 0
    function allowed(req, kind) {
        const key = req.headers["cf-connecting-ip"] || req.socket.remoteAddress
        if (!attempts.has(key) && attempts.size < 2048) attempts.set(key, { http: budget(300, Infinity, 60000), upgrade: budget(90, Infinity, 60000) })
        return attempts.get(key)?.[kind](0)
    }

    const sockets = new Set()
    const hosts = new WebSocketServer({ noServer: true, maxPayload: maxHostBytes, perMessageDeflate: false })
    const viewers = new WebSocketServer({ noServer: true, maxPayload: maxViewerBytes, perMessageDeflate: false })
    const hostname = new URL(origin).host
    const server = createServer((req, res) => {
        res.setHeader("Cache-Control", "no-store")
        res.setHeader("Referrer-Policy", "no-referrer")
        res.setHeader("X-Content-Type-Options", "nosniff")
        res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
        res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'self'; connect-src ${origin.replace(/^http/, "ws")}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src blob: data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
        if (!allowed(req, "http")) {
            denied++
            return res.writeHead(429).end()
        }
        const route = (req.headers.host === hostname || req.url === "/healthz") && routes.get(req.url)
        if (!route || !["GET", "HEAD"].includes(req.method)) return res.writeHead(404).end()
        res.writeHead(200, { "Content-Type": route[0] }).end(route[1])
    })
    server.maxConnections = 256
    server.headersTimeout = 10000
    server.requestTimeout = 15000

    function register(host, app, ip, duration) {
        const invite = randomBytes(32).toString("base64url")
        // Desktops through 1.16.6 use the bare host path and expect a four-hour deadline.
        const interval = duration === "until-stopped" ? null : Number(duration ?? 4) * hourMs
        const peers = new Map()
        const room = { app, host, peers, ip, expires: interval === null ? null : Date.now() + interval, serial: 0 }
        rooms.set(invite, room)
        let timeout
        function scheduleExpiry() {
            clearTimeout(timeout)
            if (room.expires === null) return
            const remaining = room.expires - Date.now()
            if (remaining <= 0) return host.terminate()
            // Multiple extensions can exceed Node's signed 32-bit timeout limit.
            timeout = setTimeout(scheduleExpiry, Math.min(remaining, 2147483647))
        }
        scheduleExpiry()
        const allowed = budget(800, 24 * 1024 * 1024)
        host.on("close", () => {
            clearTimeout(timeout)
            rooms.delete(invite)
            for (const viewer of peers.values()) viewer.close(4001, "Sharing ended")
        })
        host.on("message", (bytes, binary) => {
            if (binary || !allowed(bytes.length) || expired(room)) {
                denied++
                return host.terminate()
            }
            try {
                const packet = JSON.parse(bytes.toString())
                if (expired(room)) return host.terminate()
                if (!Array.isArray(packet)) {
                    // Only the room's host can extend. Retrying an unconfirmed deadline is idempotent.
                    if (!duration || interval === null || !Number.isSafeInteger(packet?.extend)) return
                    if (packet.extend === room.expires && Number.isSafeInteger(room.expires + interval)) {
                        room.expires += interval
                        scheduleExpiry()
                    }
                    if (packet.extend + interval === room.expires) send(host, { extended: packet.extend, expires: room.expires })
                    return
                }
                const [id, message] = packet
                const viewer = peers.get(id)
                if (!viewer) return
                if (message === null) viewer.close(4001, "Disconnected")
                else send(viewer, message)
            } catch {
                host.terminate()
            }
        })
        send(host, { invite, expires: room.expires, duration })
    }

    function joinRoom(viewer, app) {
        const timeout = setTimeout(() => viewer.terminate(), 5000)
        viewer.once("close", () => clearTimeout(timeout))
        viewer.once("message", (bytes, binary) => {
            clearTimeout(timeout)
            const room = !binary && bytes.length === 43 && rooms.get(bytes.toString())
            if (!room || room.app !== app || room.peers.size >= 10 || room.host.readyState !== WebSocket.OPEN || expired(room)) {
                denied++
                return viewer.close(4001, "Invitation unavailable")
            }
            const id = ++room.serial
            room.peers.set(id, viewer)
            const allowed = budget(120, 256 * 1024)
            viewer.on("close", () => {
                room.peers.delete(id)
                send(room.host, [id, "leave"])
            })
            viewer.on("message", (data, isBinary) => {
                if (isBinary || !allowed(data.length) || expired(room)) {
                    denied++
                    return viewer.terminate()
                }
                try {
                    const packet = JSON.parse(data.toString())
                    if (expired(room)) return viewer.terminate()
                    send(room.host, [id, "message", packet])
                } catch {
                    viewer.terminate()
                }
            })
            send(room.host, [id, "join"])
        })
    }

    server.on("upgrade", (req, socket, head) => {
        const [, role, app, duration] = /^\/(host|join)\/([a-z_]+)(?:\?duration=(until-stopped|1|4|8|12|24))?$/.exec(req.url || "") || []
        const host = role === "host"
        const ip = req.headers["cf-connecting-ip"] || socket.remoteAddress
        const valid = req.headers.host === hostname && apps.includes(app) && (host ? req.headers.origin === undefined : !duration && req.headers.origin === origin)
        const full = sockets.size >= 128 || (host && (rooms.size >= 32 || [...rooms.values()].filter((room) => room.ip === ip).length >= 8))
        if (!valid || full || !allowed(req, "upgrade")) {
            denied++
            return socket.destroy()
        }
        const endpoint = host ? hosts : viewers
        endpoint.handleUpgrade(req, socket, head, (ws) => {
            sockets.add(ws)
            ws.on("error", () => ws.terminate())
            ws.on("close", () => sockets.delete(ws))
            ws.on("pong", () => (ws.alive = true))
            ws.alive = true
            if (host) register(ws, app, ip, duration)
            else joinRoom(ws, app)
        })
    })

    const sweep = setInterval(() => {
        if (denied >= 10) console.warn(`FreeShow Connect rejected ${denied} requests in the past minute`)
        denied = 0
        attempts.clear()
    }, 60000)
    const heartbeat = setInterval(() => {
        for (const socket of sockets) {
            if (!socket.alive) socket.terminate()
            else if (socket.readyState === WebSocket.OPEN) {
                socket.alive = false
                socket.ping()
            }
        }
    }, 15000)
    server.on("close", () => {
        clearInterval(sweep)
        clearInterval(heartbeat)
    })
    return {
        server,
        close() {
            for (const ws of sockets) ws.terminate()
            server.close()
        }
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const relay = createRelay()
    relay.server.listen(5598, "127.0.0.1", () => console.info("FreeShow Connect listening on 127.0.0.1:5598"))
    process.once("SIGTERM", relay.close)
    process.once("SIGINT", relay.close)
}
