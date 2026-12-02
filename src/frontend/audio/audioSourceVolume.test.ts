import { describe, expect, it } from "vitest"
import { getAudioSourceVolumeTargetKeys } from "./audioSourceVolume"

describe("audio source volume routing", () => {
    const sharedSourceKeys = ["video_primary", "video_secondary"]

    it("changes only the requested output when a media path is shared", () => {
        expect(getAudioSourceVolumeTargetKeys("video", "primary", sharedSourceKeys)).toEqual(["video_primary"])
    })

    it("keeps unscoped volume updates shared across matching sources", () => {
        expect(getAudioSourceVolumeTargetKeys("video", undefined, ["video", ...sharedSourceKeys, "audio"])).toEqual(["video", ...sharedSourceKeys])
    })
})
