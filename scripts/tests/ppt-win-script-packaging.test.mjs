import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"

const script = "src/electron/output/ppt/winPowerPoint.ps1"

test("the Windows PowerPoint script exists and is shipped by both electron-builder configs", () => {
    assert.ok(fs.existsSync(script))

    const yaml = fs.readFileSync("config/building/electron-builder.yaml", "utf8")
    const internal = fs.readFileSync("config/building/electron-builder.internal.js", "utf8")
    for (const config of [yaml, internal]) {
        assert.ok(config.includes(script), "builder config lists the script")
        assert.ok(config.includes("winPowerPoint.ps1"))
    }
})

test("the script speaks UTF-8 JSON lines with request ids and never uses ActivePresentation", () => {
    const text = fs.readFileSync(script, "utf8")
    assert.match(text, /\[Console\]::InputEncoding = \$utf8/)
    assert.match(text, /\[Console\]::OutputEncoding = \$utf8/)
    assert.match(text, /UTF8Encoding\(\$false\)/)
    // a piped one element array would collapse to a scalar in PowerShell 5.1
    assert.match(text, /ConvertTo-Json -InputObject \$response -Compress -Depth 5/)
    assert.match(text, /\[string\[\]\]/)
    assert.match(text, /id = \$id/)
    assert.ok(!/ActivePresentation/i.test(text.replace(/#.*$/gm, "")), "only comments mention ActivePresentation")
})

test("the script finds its own presentation and window, and sets the slideshow screen", () => {
    const text = fs.readFileSync(script, "utf8").replace(/#.*$/gm, "")
    // never the user's own decks: no indexing of Presentations
    assert.ok(!/Presentations\s*[(\[]\s*\d/.test(text))
    assert.match(text, /PPTFrameClass/)
    assert.match(text, /POWERPNT/)
    assert.match(text, /DisplayMonitor/)
    assert.match(text, /SetProcessDPIAware/)
    assert.match(text, /ShowType = 1/)
    // Saved is set before Run, so no "Save your changes?" dialog blocks COM
    assert.ok(text.indexOf("$deck.Saved = -1") < text.indexOf("$settings.Run()"))
})

test("slide pictures are exported 960 px wide from our own presentation", () => {
    const text = fs.readFileSync(script, "utf8").replace(/#.*$/gm, "")
    assert.match(text, /\$width = 960/)
    assert.match(text, /Slides\.Item\(\[int\]\$index\)\.Export/)
})

test("a replacement process that cannot attach answers closed only when no PowerPoint process exists", () => {
    const text = fs.readFileSync(script, "utf8").replace(/#.*$/gm, "")
    const stat = text.slice(text.indexOf("function Invoke-Command-Stat"), text.indexOf("function Invoke-Command-Info"))
    assert.match(stat, /Get-Process -Name POWERPNT/)
    assert.match(stat, /throw "not attached"/)
    // the throw comes before the closed answer for the no-app case
    assert.ok(stat.indexOf('throw "not attached"') < stat.indexOf('state = "closed"'))
})
