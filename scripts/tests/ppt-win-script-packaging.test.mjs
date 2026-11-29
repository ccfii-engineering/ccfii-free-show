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
    assert.match(text, /ConvertTo-Json -Compress -Depth 5/)
    assert.match(text, /id = \$id/)
    assert.ok(!/ActivePresentation/i.test(text.replace(/#.*$/gm, "")), "only comments mention ActivePresentation")
})
