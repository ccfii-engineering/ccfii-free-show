import { describe, expect, it } from "vitest"
import { decodeConnectorText } from "./connectorText"

const asLatin1 = (bytes: number[]) => Buffer.from(bytes).toString("latin1")

describe("decodeConnectorText", () => {
    it("restores cp1252 curly quotes and dashes on Windows", () => {
        expect(decodeConnectorText(asLatin1([0x93, 0x48, 0x69, 0x94, 0x20, 0x96, 0x20, 0x92]), "win32")).toBe("“Hi” – ’")
    })

    it("keeps plain Latin-1 letters", () => {
        expect(decodeConnectorText(asLatin1([0x63, 0x61, 0x66, 0xe9]), "win32")).toBe("café")
    })

    it("reads UTF-8 bytes when the connector wrote them", () => {
        expect(decodeConnectorText(asLatin1([...Buffer.from("é’ ok")]), "win32")).toBe("é’ ok")
    })

    it("leaves ASCII and other platforms alone", () => {
        expect(decodeConnectorText("plain", "win32")).toBe("plain")
        expect(decodeConnectorText("é", "darwin")).toBe("é")
        expect(decodeConnectorText(undefined, "win32")).toBe("")
    })
})
