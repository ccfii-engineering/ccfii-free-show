import { get, writable } from "svelte/store"
import { uid } from "uid"
import { Main } from "../../../../types/IPC/Main"
import { sendMain } from "../../../IPC/main"
import { activePopup, alertMessage, presentationData } from "../../../stores"
import { clearBackground } from "../../output/clear"
import { setOutput } from "../../helpers/output"
import { createPptLaunch, setActivePptLaunch, type LaunchPhase } from "./pptLaunch"

export const pptLaunchPhase = writable<LaunchPhase>("idle")

export const pptLaunch = createPptLaunch({
    newToken: () => uid(),
    start: (request) => sendMain(Main.START_SLIDESHOW, request),
    stop: () => sendMain(Main.PRESENTATION_CONTROL, { action: "stop" }),
    showSlide: (path, name) => {
        const data = get(presentationData)
        setOutput("slide", { type: "ppt", id: path, name, page: (data.stat?.position || 1) - 1, pages: data.stat?.slides })
    },
    clearBackground: () => clearBackground(),
    alert: (message) => {
        alertMessage.set(message)
        activePopup.set("alert")
    },
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    onPhase: (phase) => pptLaunchPhase.set(phase)
})
setActivePptLaunch(pptLaunch)
