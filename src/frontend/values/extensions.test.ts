import { describe, expect, it } from "vitest"
import { controllerExtensions, presentationExtensions } from "./extensions"

describe("presentation extensions", () => {
    it("lets Controller mode open every slideshow format", () => {
        for (const extension of ["ppt", "pptx", "pptm", "pps", "ppsx", "ppsm", "pot", "potx", "potm", "odp", "key"]) expect(controllerExtensions).toContain(extension)
    })

    it("keeps the default rendered import and drop list unchanged", () => {
        expect(presentationExtensions).toEqual(["ppt", "pptx", "key"])
    })
})
