// The Remote uses the tablet layout from this width up (a laptop or desktop browser at 1280-1920 px gets it), the phone layout below.
export const TABLET_MIN_WIDTH = 1000

export function remoteLayout(width: number): "tablet" | "phone" {
    return width >= TABLET_MIN_WIDTH ? "tablet" : "phone"
}
