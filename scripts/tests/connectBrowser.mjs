// Run after build:servers:prod. Exercise the shipped clients and actual relay
// without starting Electron, touching a presentation or using an external host.
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:net"
import { createServer as createHttpServer } from "node:http"
import { fileURLToPath } from "node:url"
import express from "express"
import { Server } from "socket.io"
import { chromium } from "playwright"
import { WebSocket } from "ws"
import { createRelay } from "../connect-relay.mjs"

// Imported show text, icons and every level of authored styles are untrusted.
const overlay = "position:fixed;inset:0;z-index:2147483647;pointer-events:auto;background:red"
const markup = `<a id="imported-link" style="${overlay}" href="/">Imported text</a>`
const slide = {
    group: "Sample",
    color: `red;${overlay}`,
    settings: { color: `black;${overlay}` },
    items: [
        { type: "text", style: `width:1600px;height:800px;${overlay}`, align: overlay, specialStyle: { lineBg: `red;${overlay}` }, lines: [{ align: overlay, text: [{ value: markup, style: `font-size:64px;${overlay}` }] }] },
        { type: "icon", style: overlay, customSvg: `<svg id="imported-svg" style="${overlay}"><a href="/"><text>Imported icon</text></a></svg>` }
    ]
}
const show = { id: "sample", name: "Sample show", settings: { activeLayout: "main" }, layouts: { main: { name: "Main", slides: [{ id: "first" }] } }, slides: { first: slide } }

async function checkPreview(page) {
    await page.locator(".item .break span").first().waitFor()
    assert.equal(await page.locator(".item .break span").first().textContent(), markup)
    assert.equal(await page.locator("#imported-link, #imported-svg, .item a, .item svg").count(), 0)
    assert.equal(await page.locator(".slide, .slide *, .item, .item *").evaluateAll((nodes) => nodes.some((node) => getComputedStyle(node).position === "fixed")), false)
    assert.equal(
        await page
            .locator(".item .break span")
            .first()
            .evaluate((node) => node.style.fontSize),
        "64px"
    )
}

const unsafeScalar = `red;${overlay};--authored-rule:yes`
const badSize = { width: `16;${overlay}`, height: 9 }
const emptyMarker = '<form id="imported-form" onfocus=""></form>'
const note = `Stage note\n\n${emptyMarker}\n<style>body {color:red}</style>\n${markup}`
const chordKeys = ["<i>neg</i>", "<i>in</i>", "<i>end</i>"]
const lyric = "Verse {time_}[_VB]Second\n\nThird <br>"
const stageLine = (value) => ({ align: `text-align:center;${overlay}`, text: [{ value, style: `font-size:50px;color:#01ba73;${overlay}` }] })
const stageClock = { type: "custom", customFormat: "[Clock]", autoSize: unsafeScalar, style: overlay }
const icon = { ...slide.items[1], style: `left:0px;top:0px;width:100px;height:100px;${overlay}` }
const stageItem = {
    type: "text",
    style: `left:140px;top:80px;width:1640px;height:900px;${overlay}`,
    align: `align-items:center;${overlay}`,
    button: { press: "press", release: "release" },
    specialStyle: { lineGap: unsafeScalar, lineRadius: unsafeScalar, lineBg: unsafeScalar },
    lines: [{ ...stageLine("Melody"), chords: [{ id: "root", pos: 0, key: "C" }] }, { ...stageLine("Alternate"), chords: chordKeys.map((key, i) => ({ key, id: "chord" + i, pos: [-1, 2, 80][i] })) }, stageLine(lyric), stageLine(""), stageLine(markup)]
}
const stageShow = {
    ...show,
    layouts: { main: { slides: [{ id: "first" }, { id: "second" }] } },
    slides: {
        first: {
            notes: note,
            settings: { resolution: badSize },
            items: [stageItem, icon, { type: "clock", style: "left:0px;top:0px;width:120px;height:50px;font-size:18px;", clock: stageClock }]
        },
        second: { items: [{ ...stageItem, lines: [stageLine("Next cues"), stageLine("Hidden line")] }] }
    }
}
const stageOut = { id: "screen", out: { slide: { id: show.id, layout: "main", index: 0 } } }
function box(type, label, x, y, width, height, props = {}) {
    return { type, label, align: unsafeScalar, alignX: unsafeScalar, auto: false, style: `left:${x}px;top:${y}px;width:${width}px;height:${height}px;font-size:28px;color:#b9f5a1;${overlay}`, ...props }
}
const stageLayout = {
    id: "one",
    name: "Test layout",
    settings: { output: "screen", resolution: badSize, color: unsafeScalar, labels: true, labelColor: unsafeScalar },
    items: {
        notesBox: box("slide_notes", "Notes box", 0, 0, 900, 390),
        current: box("slide_text", "Current", 920, 0, 1000, 490, { chords: { enabled: true, color: unsafeScalar, size: unsafeScalar, offsetY: unsafeScalar } }),
        styled: box("slide_text", "Styled", 0, 450, 900, 610, { keepStyle: true, includeMedia: true, chords: true, chordsData: { color: unsafeScalar, size: unsafeScalar, offsetY: unsafeScalar } }),
        neighbor: box("slide_text", "Neighbor", 930, 555, 550, 150, { slideOffset: 1, lineCount: 1, includeMedia: true }),
        mirror: box("current_output", "Mirror", 1510, 555, 390, 150),
        direct: box("text", "Direct", 920, 770, 470, 180, { lines: [stageLine("Layout {cue}"), stageLine(emptyMarker)], button: stageItem.button }),
        custom: box("icon", "Custom", 1410, 770, 100, 120, { customSvg: icon.customSvg }),
        bundled: box("icon", "Bundled", 1530, 770, 100, 120, { id: "circle" }),
        tracker: box("slide_tracker", "Progress", 1640, 770, 130, 120, { tracker: { accent: unsafeScalar } }),
        wall: box("clock", "Wall", 1780, 770, 130, 120, { clock: stageClock }),
        timer: box("timer", "Countdown", 920, 975, 470, 100, { timer: { id: "watch" }, align: `text-align:center;${overlay}` }),
        "variables#cue": box(undefined, "Value", 1430, 960, 470, 100)
    }
}

const stageBox = (page, label) => page.getByText(label, { exact: true }).locator("..")

async function checkStageDom(page) {
    assert.equal(await page.locator(".slide :is(a, form, style, i, [onfocus], .clickable, [tabindex='0']), #imported-svg, #imported-link, #imported-form").count(), 0)
    assert.equal(await page.locator(".slide svg").count(), 1)
    assert.equal((await stageBox(page, "Bundled").locator("svg path").count()) > 0, true)
    assert.deepEqual(await page.locator(".slide, .slide *").evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).position === "fixed" || /authored-rule|2147483647|pointer-events:\s*auto|--variable-|--slide-group-|inset:\s*0/.test(node.getAttribute("style") || "")).map((node) => node.getAttribute("style"))), [])
}

async function transpose(page, current) {
    // Slide remounts every box 200 ms after its initial measurement.
    await current.waitFor()
    await page.waitForTimeout(250)
    const chord = current.locator(".chord").first()
    assert.equal(await chord.textContent(), "C")
    await current.locator(".break:not(.chords) span").first().click()
    await current.getByRole("button", { name: "+1", exact: true }).click()
    assert.equal(await chord.textContent(), "C#")
    await current.getByRole("button", { name: "0", exact: true }).click()
    assert.equal(await chord.textContent(), "C")
}

async function checkStage(page, send, received) {
    const current = stageBox(page, "Current")
    const notes = stageBox(page, "Notes box").locator(".autoFontSize span")
    const styled = stageBox(page, "Styled")
    await notes.waitFor()
    assert.equal(await notes.innerText(), note)
    for (const item of [current, styled]) {
        const lines = item.locator(".break:not(.chords) span")
        assert.deepEqual(await lines.allTextContents(), ["Melody", "Alternate", lyric.replace("[_VB]", "\n"), "\n", markup])
        assert.equal(await lines.nth(2).innerText(), lyric.replace("[_VB]", "\n"))
        assert.deepEqual(await item.locator(".chord").allTextContents(), ["C", ...chordKeys])
        assert.ok(await item.locator(".chord").first().isVisible())
    }
    assert.equal(
        await styled
            .locator(".break:not(.chords) span")
            .first()
            .evaluate((node) => getComputedStyle(node).color),
        "rgb(1, 186, 115)"
    )
    assert.equal(await current.evaluate((node) => node.offsetLeft), 920)
    assert.equal(await current.evaluate((node) => getComputedStyle(node.firstElementChild.nextElementSibling).contain), "paint")
    await page.getByText("Layout {cue}", { exact: true }).waitFor()
    await page.getByText("Cue {literal}", { exact: true }).waitFor()
    await page.getByText("Next cues", { exact: true }).waitFor()
    assert.equal(await page.getByText("Hidden line", { exact: true }).count(), 0)
    assert.equal(await page.locator(".clock").count(), 2)
    await page.waitForFunction(() => document.querySelector(".slide img")?.naturalWidth === 24)
    assert.equal(await page.locator(".slide img").count(), 1)
    assert.equal(await page.locator(".slide img").evaluate((img) => img.style.objectFit), "contain")
    assert.equal(
        await stageBox(page, "Progress")
            .locator(".progress")
            .evaluate((node) => node.style.getPropertyValue("--accent")),
        ""
    )
    const timer = stageBox(page, "Countdown").locator(".autoFontSize > div")
    assert.equal(await timer.evaluate((node) => node.style.color), "rgb(255, 128, 0)")
    send("ACTIVE_TIMERS", [{ id: "watch", currentTime: 61 }])
    await page.getByText("01:01", { exact: true }).waitFor()
    assert.equal(await timer.evaluate((node) => node.style.color), "rgb(255, 65, 54)")
    assert.equal(
        await stageBox(page, "Neighbor").evaluate((box) => {
            const rect = box.getBoundingClientRect()
            return box.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        }),
        true
    )
    await checkStageDom(page)
    await transpose(page, current)
    await page.mouse.click(300, 120)
    await current.locator(".actions").waitFor({ state: "hidden" })
    await page.getByText("Layout {cue}", { exact: true }).click()
    await page.locator(".clicked button").nth(1).click()
    await page.getByText("Text-to-Speech", { exact: true }).waitFor()
    await page.locator(".close-btn").click()
    const updated = structuredClone(stageShow)
    updated.slides.first.items[0].lines[0].chords[0].key = "D"
    updated.slides.first.notes = "Updated " + note
    updated.slides.first.items[0].lines[0].text[0].value = "Updated " + markup
    send("SHOW_DATA", { id: show.id, show: updated })
    await current.getByText("Updated " + markup, { exact: true }).waitFor()
    assert.equal(await notes.innerText(), "Updated " + note)
    assert.equal(await current.locator(".chord").first().textContent(), "D")
    await checkStageDom(page)
    const temp = (name) => [{ ...stageItem, lines: [stageLine(name + markup)] }, icon]
    const scripture = { id: "temp", tempItems: temp("Temporary "), nextSlides: [temp("Upcoming ")] }
    send("OUT", { id: "screen", out: { slide: scripture } })
    await current.getByText("Temporary " + markup, { exact: true }).waitFor()
    await styled.getByText("Temporary " + markup, { exact: true }).waitFor()
    await page.getByText("Upcoming " + markup, { exact: true }).waitFor()
    await checkStageDom(page)
    send("OUT_SLIDE_CACHE", { screen: { ...scripture, nextSlides: [temp("Cached ")] } })
    send("OUT", { id: "screen", out: { slide: null } })
    await page.getByText("Cached " + markup, { exact: true }).waitFor()
    assert.equal(await current.locator(".break").count(), 0)
    await checkStageDom(page)
    assert.equal(received.find((msg) => msg.channel === "LAYOUT").data.password, "sample")
    assert.deepEqual(
        received.map((msg) => msg.channel).filter((key) => !["LAYOUTS", "LAYOUT", "REQUEST_PROGRESS", "STREAM_SUBSCRIBE", "STREAM_UNSUBSCRIBE"].includes(key)),
        []
    )
}

async function checkLanStage(browser) {
    const app = express()
    app.use(express.static(fileURLToPath(new URL("../../build/electron/stage/", import.meta.url))))
    const server = createHttpServer(app)
    const io = new Server(server)
    const requests = []
    io.on("connection", (socket) => {
        socket.on("STAGE", ({ channel, data, listenerId }) => {
            const send = (channel, data) => socket.emit("STAGE", { channel, data })
            if (channel === "LAYOUTS") send("LAYOUTS", [{ id: "lan", name: "LAN", password: false }])
            if (channel === "LAYOUT") {
                const slide = { notes: "<strong>Rich notes</strong>\nNext line", items: [{ type: "text", style: "", lines: [{ align: "", text: [{ value: "Melody", style: "" }], chords: [{ id: "note", pos: 0, key: "C" }] }] }] }
                send("SHOW_DATA", { id: show.id, show: { ...show, slides: { first: slide } } })
                send("OUT", stageOut)
                send("LAYOUT", {
                    id: "lan",
                    settings: { labels: true },
                    items: {
                        notesBox: { type: "slide_notes", label: "Rich", style: "left:0px;top:0px;width:900px;height:400px;letter-spacing:3px;" },
                        current: { type: "slide_text", label: "Music", style: "left:920px;top:0px;width:1000px;height:450px;font-size:50px;", chords: true, auto: false },
                        direct: { type: "text", style: "left:0px;top:500px;width:900px;height:400px;", lines: [{ align: "", text: [{ value: "{cue}", style: "" }] }] },
                        custom: { type: "icon", style: "left:950px;top:560px;width:150px;height:150px;", customSvg: '<svg id="local-icon"><circle r="10"/></svg>' }
                    }
                })
            }
            if (channel === "API:get_dynamic_value") {
                requests.push(data.value)
                socket.emit("STAGE", { channel, listenerId, data: data.value === "{cue}" ? "<b>Local cue</b>" : "" })
            }
        })
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    try {
        await page.goto("http://127.0.0.1:" + server.address().port)
        assert.equal(await page.locator('meta[name="freeshow-connect"]').count(), 0)
        await page.locator(".slide strong").waitFor()
        await page.locator(".slide b").waitFor()
        assert.ok(requests.includes("{cue}"))
        assert.equal(await page.locator(".slide b").innerText(), "Local cue")
        assert.equal(await page.locator("#local-icon circle").count(), 1)
        assert.equal(await stageBox(page, "Rich").evaluate((node) => node.style.letterSpacing), "3px")
        await transpose(page, stageBox(page, "Music"))
        assert.deepEqual(errors, [])
        console.info("LAN Stage client passed")
    } finally {
        await page.close()
        await new Promise((resolve) => io.close(resolve))
    }
}

const reserve = createServer().listen(0, "127.0.0.1")
await once(reserve, "listening")
const port = reserve.address().port
await new Promise((resolve) => reserve.close(resolve))
const origin = "http://127.0.0.1:" + port
const relay = createRelay({ origin })
relay.server.listen(port, "127.0.0.1")
await once(relay.server, "listening")
let browser
try {
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 420, height: 780 } })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("request", (request) => {
        if (!request.url().startsWith(origin + "/") && !request.url().startsWith("data:")) errors.push("Unexpected network request")
    })
    page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text())
    })
    for (const path of ["/socket.io/?transport=polling", "/api", "/servers.js", "/cam/", "/remote/sw.js", "/remote/client.js.map", "/stage/html/navigation.js", "/stage/html/show.css", "/stage/navigation.js", "/stage/html/"]) assert.equal((await page.request.get(origin + path)).status(), 404)
    await page.goto(origin)
    await page.evaluate(() => {
        localStorage.password = "previous-site"
        localStorage.password_one = "previous-layout"
    })
    const jpeg = await page.evaluate(() => {
        const canvas = document.createElement("canvas")
        canvas.width = canvas.height = 24
        const ctx = canvas.getContext("2d")
        ctx.fillStyle = "red"
        ctx.fillRect(0, 0, 24, 24)
        return canvas.toDataURL("image/jpeg").split(",")[1]
    })
    for (const app of ["remote", "stage", "controller", "output_stream"]) {
        const host = new WebSocket(`ws://127.0.0.1:${port}/host/${app}`)
        const [welcome] = await once(host, "message")
        const { invite } = JSON.parse(welcome.toString())
        const received = []
        let sendToStage
        if (app === "stage") await page.setViewportSize({ width: 1920, height: 1080 })
        host.on("message", (packet) => {
            const [id, type, request] = JSON.parse(packet.toString())
            const send = (channel, data) => host.send(JSON.stringify([id, { channel, data }]))
            if (type === "join") {
                if (app === "remote" || app === "controller") host.send(JSON.stringify([id, { controlWindow: "initial" }]))
                host.send(JSON.stringify([id, "ready"]))
                if (app === "output_stream") send("STREAM", { id: "screen", jpeg, size: badSize })
                return
            }
            if (type !== "message") return
            received.push(request)
            if (request.channel === "PASSWORD") send("PASSWORD", { password: true })
            if (request.channel === "ACCESS") {
                send("ACCESS", null)
                send("SHOWS", {})
                host.send(JSON.stringify([id, { controlWindow: "updated" }]))
                send("SHOW", show)
                send("OUT", { slide: 0, layout: "main", show })
            }
            if (request.channel === "LAYOUTS") send("LAYOUTS", [{ id: "one", name: "Test layout", password: true }])
            if (request.channel === "LAYOUT") {
                if (request.data.password !== "sample") return send("ERROR", "wrongPass")
                sendToStage = send
                send("SHOW_DATA", { id: show.id, show: stageShow })
                send("OUT", stageOut)
                send("VARIABLES", { cue: { type: "text", text: "Cue {literal}", name: unsafeScalar }, size: { type: "number", number: unsafeScalar, name: "size" } })
                send("TIMERS", { watch: { type: "counter", start: 0, end: 60, warn: true, warnColor: unsafeScalar, overflow: true, overflowColor: unsafeScalar } })
                send("ACTIVE_TIMERS", [{ id: "watch", currentTime: 45 }])
                send("BACKGROUND", { path: "data:image/jpeg;base64," + jpeg, mediaStyle: { fit: unsafeScalar, filter: unsafeScalar, blend: unsafeScalar, flipped: true }, next: { path: "data:image/svg+xml;base64,PHN2Zy8+" } })
                send("LAYOUT", stageLayout)
            }
            if (request.channel === "STREAM_SUBSCRIBE") send("STREAM_FRAME", { id: "screen", jpeg, size: badSize })
            if (request.channel === "PRESENTER_SUBSCRIBE") {
                host.send(JSON.stringify([id, { controlWindow: "updated" }]))
                send("PRESENTER_STATE", { outputId: "screen", revision: 1, notes: "Test notes", current: { slide }, next: null })
            }
        })
        await page.goto(`${origin}/${app}/#${invite}`)
        await page.waitForFunction(() => !location.hash)
        if (app === "stage" || app === "remote") {
            await page.locator("#password-input").fill("sample")
            await page.locator("#password-input").press("Enter")
        }
        if (app === "remote") {
            await page.locator(".phoneMode").waitFor()
            assert.equal(received[0].channel, "PASSWORD")
            assert.equal(received.find((msg) => msg.channel === "ACCESS").data, "sample")
            await checkPreview(page)
            await page.locator(".bottom-tabs button").last().click()
            await page.locator(".mode-toggle button").click()
            await page.locator(".lyrics .lyric").waitFor()
            assert.equal(await page.locator(".lyrics .lyric").textContent(), markup)
            assert.equal(await page.locator(".lyrics a").count(), 0)
            await page.keyboard.press("ArrowRight")
            await page.setViewportSize({ width: 1200, height: 800 })
            await page.locator(".tabletMode .center-panel .item").first().waitFor()
            await checkPreview(page)
            await page.locator('.center-panel button[class~="#slideViews"]').click()
            await page.locator(".center-panel .lyric").waitFor()
            assert.equal(await page.locator(".center-panel .lyric").textContent(), markup)
            assert.equal(await page.locator(".center-panel .lyric a").count(), 0)
            await page.setViewportSize({ width: 420, height: 780 })
        }
        if (app === "controller") {
            await page.getByText("Test notes").waitFor()
            await checkPreview(page)
            await page.locator("button.primary").click()
        }
        if (app === "output_stream" || app === "stage") {
            await page.waitForFunction(() => {
                const canvas = document.querySelector("canvas.previewCanvas")
                return canvas && canvas.width && canvas.height && canvas.getContext("2d").getImageData(0, 0, 1, 1).data[0] > 180
            })
            assert.equal(await page.locator("canvas.previewCanvas").evaluate((node) => node.style.aspectRatio), "16 / 9")
        }
        if (app === "stage") {
            await checkStage(page, sendToStage, received)
            await page.setViewportSize({ width: 420, height: 780 })
        }
        assert.equal(await page.evaluate(() => localStorage.password), "previous-site")
        assert.equal(JSON.stringify(received).includes("previous-"), false)
        host.close()
        await page.getByText(/Sharing has ended/).waitFor()
        if (app === "controller" || app === "remote") {
            assert.equal(received[0].controlWindow, "initial")
            assert.deepEqual(
                received.map((msg) => msg.sequence),
                received.map((_, i) => i + 1)
            )
            const action = received.find((msg) => (app === "controller" ? msg.channel === "ACTION" && msg.data.id === "next" : msg.channel === "API:next_slide"))
            assert.equal(action?.controlWindow, "updated")
        }
        assert.deepEqual(errors, [])
        console.info(`${app} client passed`)
    }
    await checkLanStage(browser)
} finally {
    await browser?.close()
    relay.close()
}
