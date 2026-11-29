import { describe, expect, it } from "vitest"
import { controllerExtensions, getPresentationDropKind, presentationExtensions } from "./extensions"

describe("presentation extensions", () => {
    it("lets Controller mode open every slideshow format", () => {
        for (const extension of ["ppt", "pptx", "pptm", "pps", "ppsx", "ppsm", "pot", "potx", "potm", "odp", "key"]) expect(controllerExtensions).toContain(extension)
    })

    it("keeps the default rendered import and drop list unchanged", () => {
        expect(presentationExtensions).toEqual(["ppt", "pptx", "key"])
    })

    it("keeps .pptx drops on the rendered import and sends other slideshow formats to Controller mode", () => {
        expect(getPresentationDropKind("pptx")).toBe("rendered")
        expect(getPresentationDropKind("PPTX")).toBe("rendered")
        for (const extension of ["ppt", "pptm", "pps", "ppsx", "ppsm", "pot", "potx", "potm", "odp", "key"]) expect(getPresentationDropKind(extension)).toBe("controller")
        expect(getPresentationDropKind("pdf")).toBeNull()
    })
})
