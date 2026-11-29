import { uid } from "uid"
import { ToMain } from "../../../types/IPC/ToMain"
import { requestToMainResult } from "../../IPC/main"

// Renders one page of a PDF to a PNG with the app's existing PDF.js job (the renderer process that also renders imported PDFs).
// One job at a time; when another job (an import) is active the page is tried again later.

export const SLIDE_PICTURE_WIDTH = 960

export async function renderPdfPagePng(pdfPath: string, pageIndex: number): Promise<Buffer> {
    const jobId = "ppt-" + uid(12)
    const open = await requestToMainResult(ToMain.PDF_RENDER_OPEN, { jobId, pdfPath }, { timeoutMs: 30_000 })
    if (open.status !== "success") throw new Error(open.status === "error" ? open.error?.message || "Could not open the PDF" : "PDF open " + open.status)
    try {
        const page = await requestToMainResult(ToMain.PDF_RENDER_PAGE, { jobId, pageIndex, maxWidth: SLIDE_PICTURE_WIDTH, maxHeight: SLIDE_PICTURE_WIDTH, maxPixels: SLIDE_PICTURE_WIDTH * SLIDE_PICTURE_WIDTH, format: "png" }, { timeoutMs: 30_000 })
        if (page.status !== "success" || !page.data) throw new Error(page.status === "error" ? page.error?.message || "Could not render the page" : "PDF render " + page.status)
        return Buffer.from(page.data.png)
    } finally {
        await requestToMainResult(ToMain.PDF_RENDER_CLOSE, { jobId }, { timeoutMs: 15_000 }).catch(() => {})
    }
}
