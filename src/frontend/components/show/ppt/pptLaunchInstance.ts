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
    // the deck is shown on the display of the first active output (PowerPoint replaces FreeShow there)
    start: (request) => sendMain(Main.START_SLIDESHOW, { ...request, outputId: getAllActiveOutputIds()[0] }),
    stop: () => sendMain(Main.PRESENTATION_CONTROL, { action: "stop" }),
    showSlide: (path, name, token) => {
        const data = get(presentationData)
        // keep the screen of the slide that is on air, so a restart does not drop the old capture before the new frame
        const previous = getAllActiveOutputIds()
            .map((id) => get(outputs)[id]?.out?.slide)
            .find((slide) => slide?.type === "ppt" && slide.id === path)
        setOutput("slide", { type: "ppt", id: path, name, page: (data.stat?.position || 1) - 1, pages: data.stat?.slides, launchToken: token, ...(previous?.screen ? { screen: previous.screen } : {}) })
    },
    targetOutputs: () => getAllActiveOutputIds().filter((id) => get(outputs)[id]?.out?.slide?.type === "ppt"),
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
