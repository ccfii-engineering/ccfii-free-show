// A step for a PowerPoint deck is sent with the token of the deck the sending view SHOWS (from the PPT_STATE or presenter snapshot it
// received). The desktop passes that token on unchanged, so a press made while the view still shows an older deck can never
// advance a newer one. Without a token there is no step.

export type PptDirection = "next" | "previous"

/** Remote: the API call for the deck view's Next or Previous, or null when the view has no token. */
export function remoteStep(direction: PptDirection, state: { token?: string } | null | undefined) {
    if (!state?.token) return null
    return { channel: `API:ppt_${direction}` as `API:${string}`, data: { token: state.token } }
}

/** Controller: the ACTION request for Next or Previous while its presenter state shows a deck, or null without a token. */
export function controllerStep(direction: PptDirection, ppt: { token?: string } | null | undefined) {
    if (!ppt?.token) return null
    return { id: `ppt_${direction}`, token: ppt.token }
}
