import { get } from "svelte/store"
import { toRemotePptState } from "../../common/presentation/pptRemoteState"
import { REMOTE, STAGE } from "../../types/Channels"
import { connections, presentationData } from "../stores"
import { isRemoteConnectionAuthorized } from "./remoteAccess"

// a Stage connection is allowed once it opened a layout (that checks the layout password)
function isStageConnectionAuthorized(connection: any) {
    return !!connection?.active
}

/** Send the PowerPoint state (slide notes!) only to connections that already passed authorization. */
export function sendPptStateToAuthorized() {
    const data = toRemotePptState(get(presentationData))
    const all = get(connections)

    Object.keys(all.REMOTE || {}).forEach((id) => {
        if (isRemoteConnectionAuthorized(id)) window.api.send(REMOTE, { id, channel: "PPT_STATE", data })
    })
    Object.entries(all.STAGE || {}).forEach(([id, connection]) => {
        if (isStageConnectionAuthorized(connection)) window.api.send(STAGE, { id, channel: "PPT_STATE", data })
    })
}
