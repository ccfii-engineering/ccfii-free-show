import { get, writable } from "svelte/store"
import { uid } from "uid"
import { Main } from "../../../../types/IPC/Main"
import { sendMain } from "../../../IPC/main"
import { activePopup, alertMessage, outputs, presentationData } from "../../../stores"
import { clearBackground } from "../../output/clear"
import { getAllActiveOutputIds, setOutput } from "../../helpers/output"
import { createPptLaunch, setActivePptLaunch, type LaunchPhase } from "./pptLaunch"

export const pptLaunchPhase = writable<LaunchPhase>("idle")
// true when no frame arrived in time: the preview shows the window chooser even if a window was selected
export const pptChoosing = writable(false)

export const pptLaunch = createPptLaunch({
    newToken: () => uid(),
    // the deck belongs to the first active output (PowerPoint replaces FreeShow on its display)
    targetOutput: () => getAllActiveOutputIds()[0] || "",
    start: (request) => sendMain(Main.START_SLIDESHOW, request),
    stop: (token) => sendMain(Main.PRESENTATION_CONTROL, { action: "stop", token }),
    showSlide: (path, name, token, outputId) => {
        const data = get(presentationData)
        // keep the screen of the slide that is on air, so a restart does not drop the old capture before the new frame
        const current = get(outputs)[outputId]?.out?.slide
        const previous = current?.type === "ppt" && current.id === path ? current : undefined
        // only the target output gets the slide: other active outputs keep their content
        setOutput("slide", { type: "ppt", id: path, name, page: (data.stat?.position || 1) - 1, pages: data.stat?.slides, launchToken: token, ...(previous?.screen ? { screen: previous.screen } : {}) }, false, outputId)
    },
    clearBackground: (outputId) => clearBackground(outputId),
    resetState: () => presentationData.set({}),
    alert: (message) => {
        alertMessage.set(message)
        activePopup.set("alert")
    },
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    onPhase: (phase) => pptLaunchPhase.set(phase)
})
setActivePptLaunch(pptLaunch)
