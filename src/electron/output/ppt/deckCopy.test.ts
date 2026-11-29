import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { cleanupDeckCopies, createDeckCopy, getDeckCopyFolder } from "./deckCopy"

describe("deck copies", () => {
    let root = ""
    let original = ""
    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "freeshow-deckcopy-test-"))
        original = path.join(root, "Tito's Deck.pptx")
        fs.writeFileSync(original, "deck bytes")
    })
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

    it("creates a unique read-only copy with the original base name in our folder", async () => {
        const one = await createDeckCopy(original, "tok1", root)
        const two = await createDeckCopy(original, "tok2", root)

        expect(path.dirname(one)).toBe(getDeckCopyFolder(root))
        expect(path.basename(one)).toBe("Tito's Deck (FreeShow tok1).pptx")
        expect(one).not.toBe(two)
        expect(one).not.toBe(original)
        expect(fs.readFileSync(one, "utf8")).toBe("deck bytes")
        expect(fs.statSync(one).mode & 0o222).toBe(0)
        // the original is untouched
        expect(fs.readFileSync(original, "utf8")).toBe("deck bytes")
        expect(fs.statSync(original).mode & 0o222).not.toBe(0)
    })

    it("never overwrites an existing copy", async () => {
        await createDeckCopy(original, "same", root)
        await expect(createDeckCopy(original, "same", root)).rejects.toThrow()
    })

    it("cleans up only our copies, keeps the live one and never touches other files", async () => {
        const folder = getDeckCopyFolder(root)
        const keep = await createDeckCopy(original, "keep", root)
        const stranger = path.join(folder, "notes.txt")
        const outside = path.join(root, "outside (FreeShow zzz).pptx")
        fs.writeFileSync(stranger, "mine")
        fs.writeFileSync(outside, "mine")

        await cleanupDeckCopies(keep, root)

        expect(fs.existsSync(keep)).toBe(true)
        expect(fs.existsSync(stranger)).toBe(true)
        expect(fs.existsSync(outside)).toBe(true)
        expect(fs.existsSync(original)).toBe(true)
        expect(fs.readdirSync(folder).filter((name) => name.includes("(FreeShow"))).toEqual([path.basename(keep)])
    })

    it("does not follow a link that has a copy name", async () => {
        const folder = getDeckCopyFolder(root)
        const target = path.join(root, "precious.pptx")
        fs.writeFileSync(target, "keep me")
        fs.symlinkSync(target, path.join(folder, "link (FreeShow lnk).pptx"))

        await cleanupDeckCopies("", root)

        expect(fs.readFileSync(target, "utf8")).toBe("keep me")
    })
})
