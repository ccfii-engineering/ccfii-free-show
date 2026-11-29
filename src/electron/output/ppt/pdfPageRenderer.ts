import { uid } from "uid"
import { ToMain } from "../../../types/IPC/ToMain"
import { requestToMainResult } from "../../IPC/main"
import { runPreviewWithRendererLock } from "../../data/pdfRenderScheduler"

// Renders one page of a PDF to a PNG with the app's existing PDF.js job (the renderer process that also renders imported PDFs).
// The job slot is shared with the PDF import: both go through pdfRenderScheduler, an import always runs first and a preview waits for it.

export const SLIDE_PICTURE_WIDTH = 960

async function withPdfJob<T>(pdfPath: string, use: (jobId: string, pageCount: number) => Promise<T>): Promise<T> {
    const jobId = "ppt-" + uid(12)
    const open = await requestToMainResult(ToMain.PDF_RENDER_OPEN, { jobId, pdfPath }, { timeoutMs: 30_000 })
    if (open.status !== "success" || !open.data) {
        // an open that timed out here can still finish in the renderer and keep the slot: close it by its id (nothing happens when it never began)
        await requestToMainResult(ToMain.PDF_RENDER_CLOSE, { jobId }, { timeoutMs: 15_000 }).catch(() => {})
        throw new Error(open.status === "error" ? open.error?.message || "Could not open the PDF" : "PDF open " + open.status)
    }
    try {
        return await use(jobId, open.data.pageCount)
    } finally {
        await requestToMainResult(ToMain.PDF_RENDER_CLOSE, { jobId }, { timeoutMs: 15_000 }).catch(() => {})
    }
}

export function renderPdfPagePng(pdfPath: string, pageIndex: number): Promise<Buffer> {
    return runPreviewWithRendererLock(() =>
        withPdfJob(pdfPath, async (jobId) => {
            const page = await requestToMainResult(ToMain.PDF_RENDER_PAGE, { jobId, pageIndex, maxWidth: SLIDE_PICTURE_WIDTH, maxHeight: SLIDE_PICTURE_WIDTH, maxPixels: SLIDE_PICTURE_WIDTH * SLIDE_PICTURE_WIDTH, format: "png" }, { timeoutMs: 30_000 })
            if (page.status !== "success" || !page.data) throw new Error(page.status === "error" ? page.error?.message || "Could not render the page" : "PDF render " + page.status)
            return Buffer.from(page.data.png)
        })
    )
}

export function countPdfPages(pdfPath: string): Promise<number> {
    return runPreviewWithRendererLock(() => withPdfJob(pdfPath, async (_jobId, pageCount) => pageCount))
}
