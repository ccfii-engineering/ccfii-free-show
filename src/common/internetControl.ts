// Only the desktop creates and checks deadlines. LAN and read-only requests
// carry none. Reject a clock rollback past the issue time as well as expiry.
export const CONTROL_WINDOW_MS = 2000

export function internetCommandExpired(deadline?: number, now = Date.now()) {
    return deadline !== undefined && (!Number.isSafeInteger(deadline) || deadline <= now || deadline > now + CONTROL_WINDOW_MS)
}
