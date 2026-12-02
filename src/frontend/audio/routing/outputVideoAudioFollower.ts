import { get, type Unsubscriber } from "svelte/store"
import type { PlaybackSnapshot, PlaybackStateMap } from "../../outputState/playbackState"
import { subscribePlaybackState } from "../../outputState/playbackStore"
import { media, outputs, styles, volume } from "../../stores"
import { downloadOnlineMedia, encodeFilePath, getExtension } from "../../components/helpers/media"
import { videoExtensions } from "../../values/extensions"
import type { OutBackground } from "../../../types/Show"
import { AudioAnalyser } from "../audioAnalyser"

type OutputVideoAudioOwner = {
    outputId: string
    identity: string
    generation: string
    sourceId: string
    audio: HTMLAudioElement
    snapshot: PlaybackSnapshot
    attached: boolean
    attaching: boolean
    playPromise: Promise<void> | null
    lastProgress: number
    lastUpdatedAt: number
    lastVolume: number | null
}

type OutputVideoAudioVolume = {
    globalVolume: number
    mediaVolume: number
}

export function calculateOutputVideoAudioVolume({ globalVolume, mediaVolume }: OutputVideoAudioVolume): number {
    const value = globalVolume * (mediaVolume / 100)
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
}

export class OutputVideoAudioFollower {
    private owners = new Map<string, OutputVideoAudioOwner>()
    private unsubscribers: Unsubscriber[] = []
    private playbackState: PlaybackStateMap | null = null
    private started = false
    private sourceSequence = 0

    private readonly handleBeforeUnload = () => this.stop()

    start() {
        if (this.started) return
        this.started = true

        this.unsubscribers.push(outputs.subscribe(() => this.reconcile()))
        this.unsubscribers.push(media.subscribe(() => this.updateOwnerVolumes()))
        this.unsubscribers.push(styles.subscribe(() => this.updateOwnerVolumes()))
        this.unsubscribers.push(volume.subscribe(() => this.updateOwnerVolumes()))
        this.unsubscribers.push(
            subscribePlaybackState((state) => {
                this.playbackState = state
                this.reconcile()
            })
        )
        window.addEventListener("beforeunload", this.handleBeforeUnload, { once: true })
    }

    stop() {
        if (!this.started) return
        this.started = false
        this.unsubscribers.forEach((unsubscribe) => unsubscribe())
        this.unsubscribers = []
        window.removeEventListener("beforeunload", this.handleBeforeUnload)
        this.owners.forEach((owner) => this.release(owner))
        this.owners.clear()
        this.playbackState = null
    }

    private reconcile() {
        if (!this.started || !this.playbackState) return

        const currentOutputs = get(outputs) || {}
        const snapshots = this.playbackState.snapshots || {}

        this.owners.forEach((owner, outputId) => {
            const output = currentOutputs[outputId]
            const background = output?.out?.background
            const identity = background?.path || background?.id || ""
            const snapshot = snapshots[outputId]
            if (!this.isEligibleOutput(output) || !this.isFollowableVideo(identity, background) || !this.isCurrentSnapshot(identity, snapshot)) {
                this.release(owner)
            }
        })

        Object.entries(currentOutputs).forEach(([outputId, output]) => {
            if (!this.isEligibleOutput(output)) return

            const background = output?.out?.background
            const identity = background?.path || background?.id || ""
            const snapshot = snapshots[outputId]
            if (!this.isFollowableVideo(identity, background) || !this.isCurrentSnapshot(identity, snapshot)) return

            const existing = this.owners.get(outputId)
            if (existing && existing.identity === identity && existing.generation === snapshot.generation) {
                existing.snapshot = snapshot
                if (!existing.attached && !existing.attaching) this.attach(existing)
                else this.sync(existing)
                return
            }

            if (existing) this.release(existing)
            this.createOwner(outputId, identity, snapshot)
        })
    }

    private isEligibleOutput(output: any): boolean {
        return !!output && !!output.enabled && !output.stageOutput
    }

    private isFollowableVideo(identity: string, background: OutBackground | null | undefined): boolean {
        if (!identity || background?.type === "player") return false
        return background?.type === "video" || videoExtensions.includes(getExtension(identity))
    }

    private isCurrentSnapshot(identity: string, snapshot?: PlaybackSnapshot): snapshot is PlaybackSnapshot {
        return !!snapshot && !!snapshot.generation && snapshot.identity === identity
    }

    private createOwner(outputId: string, identity: string, snapshot: PlaybackSnapshot) {
        const audio = new Audio()
        audio.preload = "auto"
        audio.volume = 1
        audio.muted = true
        audio.loop = false

        const owner: OutputVideoAudioOwner = {
            outputId,
            identity,
            generation: snapshot.generation,
            sourceId: `output_video_audio_${++this.sourceSequence}`,
            audio,
            snapshot,
            attached: false,
            attaching: false,
            playPromise: null,
            lastProgress: Number.NaN,
            lastUpdatedAt: Number.NaN,
            lastVolume: null
        }
        this.owners.set(outputId, owner)
        this.attach(owner)
    }

    private async attach(owner: OutputVideoAudioOwner) {
        if (owner.attaching || owner.attached) return
        owner.attaching = true
        try {
            const audioPath = /^https?:\/\//i.test(owner.identity) ? await downloadOnlineMedia(owner.identity) : owner.identity
            if (!audioPath) {
                this.release(owner)
                return
            }
            if (!this.isOwnerCurrent(owner)) return

            owner.audio.src = encodeFilePath(audioPath)
            owner.audio.load()
            await AudioAnalyser.attach(owner.sourceId, owner.audio, owner.outputId, owner.identity)
            owner.attached = AudioAnalyser.hasSource(owner.sourceId, owner.outputId)
            if (!owner.attached) {
                this.release(owner)
                return
            }

            if (!this.isOwnerCurrent(owner)) {
                AudioAnalyser.detach(owner.sourceId, owner.outputId)
                owner.attached = false
                return
            }

            AudioAnalyser.recorderActivate()
            this.sync(owner)
        } catch (error) {
            console.warn("Could not attach output video audio:", error)
            this.release(owner)
        } finally {
            owner.attaching = false
        }
    }

    private sync(owner: OutputVideoAudioOwner) {
        if (!this.isOwnerCurrent(owner)) {
            this.release(owner)
            return
        }
        if (!owner.attached) return

        const currentOutput = get(outputs)[owner.outputId]
        const background = currentOutput?.out?.background
        const backgroundVolume = (background as (OutBackground & { volume?: number }) | null | undefined)?.volume
        const mediaData = get(media)?.[owner.identity] || {}
        const style = get(styles)?.[currentOutput?.style || ""] || {}
        const snapshot = owner.snapshot
        const volumeValue = calculateOutputVideoAudioVolume({
            globalVolume: Number(get(volume)) || 0,
            mediaVolume: backgroundVolume ?? mediaData.volume ?? style.volume ?? 100
        })

        if (owner.lastVolume !== volumeValue) {
            AudioAnalyser.setSourceVolume(owner.sourceId, volumeValue, owner.outputId)
            owner.lastVolume = volumeValue
        }
        owner.audio.muted = snapshot.muted
        owner.audio.loop = snapshot.loop

        const playbackRate = Math.max(0.1, Math.min(16, Number((background as OutBackground & { speed?: string | number })?.speed) || 1))
        if (owner.audio.playbackRate !== playbackRate) owner.audio.playbackRate = playbackRate

        const elapsedBetweenReports = Number.isFinite(owner.lastUpdatedAt) ? Math.max(0, snapshot.updatedAt - owner.lastUpdatedAt) / 1000 : 0
        const expectedProgress = elapsedBetweenReports * playbackRate
        const progressJump = Number.isFinite(owner.lastProgress) && Math.abs(snapshot.progress - owner.lastProgress - expectedProgress) > 0.15
        owner.lastProgress = snapshot.progress
        owner.lastUpdatedAt = snapshot.updatedAt

        const targetTime = this.getTargetTime(snapshot, playbackRate)
        const threshold = snapshot.paused || progressJump ? 0.05 : 0.12
        if (Number.isFinite(targetTime) && (!Number.isFinite(owner.audio.currentTime) || Math.abs(owner.audio.currentTime - targetTime) > threshold)) {
            try {
                owner.audio.currentTime = targetTime
            } catch {}
        }

        if (snapshot.duration <= 0) {
            owner.audio.muted = true
            owner.audio.pause()
            return
        }

        if (snapshot.paused) {
            if (!owner.audio.paused) owner.audio.pause()
            return
        }

        if (!owner.audio.paused || owner.playPromise) return
        const attempt = owner.audio.play()
        owner.playPromise = attempt
        attempt
            .catch(() => {})
            .finally(() => {
                if (owner.playPromise === attempt) owner.playPromise = null
                if (!this.isOwnerCurrent(owner)) {
                    this.release(owner)
                    return
                }
                if (owner.snapshot.paused) owner.audio.pause()
            })
    }

    private getTargetTime(snapshot: PlaybackSnapshot, playbackRate: number): number {
        const elapsed = snapshot.paused ? 0 : Math.max(0, Date.now() - snapshot.updatedAt) / 1000
        let target = Math.max(0, snapshot.progress + elapsed * playbackRate)
        const duration = snapshot.duration > 0 ? snapshot.duration : 0
        if (duration > 0) {
            if (snapshot.loop) target %= duration
            else target = Math.min(target, duration)
        }
        return target
    }

    private updateOwnerVolumes() {
        this.owners.forEach((owner) => this.sync(owner))
    }

    private isOwnerCurrent(owner: OutputVideoAudioOwner): boolean {
        if (!this.started || this.owners.get(owner.outputId) !== owner) return false
        const output = get(outputs)[owner.outputId]
        const identity = output?.out?.background?.path || output?.out?.background?.id || ""
        const snapshot = this.playbackState?.snapshots?.[owner.outputId]
        return this.isEligibleOutput(output) && identity === owner.identity && snapshot?.identity === owner.identity && snapshot.generation === owner.generation
    }

    private release(owner: OutputVideoAudioOwner) {
        if (this.owners.get(owner.outputId) === owner) this.owners.delete(owner.outputId)
        owner.audio.pause()
        owner.audio.removeAttribute("src")
        owner.audio.load()

        if (owner.attached || AudioAnalyser.hasSource(owner.sourceId, owner.outputId)) {
            AudioAnalyser.detach(owner.sourceId, owner.outputId)
            owner.attached = false
        }
    }
}

let follower: OutputVideoAudioFollower | null = null

export function startOutputVideoAudioFollower() {
    follower ??= new OutputVideoAudioFollower()
    follower.start()
}
