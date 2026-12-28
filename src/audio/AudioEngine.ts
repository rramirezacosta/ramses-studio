import type { StereoAudio } from '../components/stemsplitter/types'
import type { TrackState } from '../types/audio'
import { decodeAudioInWorker } from './decodeAudio'

type Channel = {
  gain: GainNode
  panner: StereoPannerNode
  source?: AudioBufferSourceNode
}

export class AudioEngine {
  private context?: AudioContext
  private master?: GainNode
  private masterVolume = 1
  private channels = new Map<string, Channel>()
  private tracks: TrackState[] = []
  private startedAt = 0
  private scheduledStart = 0
  private offset = 0
  private playing = false
  private loopRange?: { start: number; end: number }
  private _duration = 0

  /**
   * Decode encoded audio off the main thread. The bytes are transferred to the
   * worker rather than cloned — duplicating a full-size file here would tie up
   * the UI thread and double peak memory for every stem.
   *
   * `decodeAudioData` detaches its input buffer, so a main-thread retry needs
   * fresh bytes. Callers that own the source can pass `reload` to re-read it
   * (e.g. from IndexedDB); without it, worker failures are surfaced directly.
   */
  async decode(data: ArrayBuffer, reload?: () => Promise<ArrayBuffer>) {
    try {
      const decoded = await decodeAudioInWorker(data)
      const frameCount = decoded.channels[0]?.length ?? 0
      if (decoded.numberOfChannels <= 0 || frameCount <= 0) {
        throw new Error('Decoded audio is empty.')
      }
      const context = this.ensureContext()
      const buffer = context.createBuffer(decoded.numberOfChannels, frameCount, decoded.sampleRate)
      decoded.channels.forEach((channel, index) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, index))
      return buffer
    } catch (error) {
      if (!reload) throw error
      const fresh = await reload()
      const context = this.ensureContext()
      return context.decodeAudioData(fresh)
    }
  }

  load(tracks: TrackState[]) {
    this.stop()
    this.clearChannels()
    this.tracks = tracks.map((track) => ({ ...track }))
    const context = this.ensureContext()
    const master = this.master!
    this.tracks.forEach((track) => {
      const gain = context.createGain()
      const panner = context.createStereoPanner()
      gain.connect(panner).connect(master)
      this.channels.set(track.id, { gain, panner })
    })
    this._duration = Math.max(0, ...this.tracks.map((track) => track.buffer.duration))
    this.applyMix()
  }

  unload() {
    this.stop()
    this.clearChannels()
    this.tracks = []
    this._duration = 0
    this.loopRange = undefined
  }

  play(offset = this.offset) {
    if (this.playing || !this.tracks.length || this.duration <= 0) return
    const context = this.ensureContext()
    if (this.channels.size === 0) {
      const master = this.master!
      this.tracks.forEach((track) => {
        const gain = context.createGain()
        const panner = context.createStereoPanner()
        gain.connect(panner).connect(master)
        this.channels.set(track.id, { gain, panner })
      })
      this.applyMix()
    }
    void context.resume()
    const clamped = Number.isFinite(offset) ? Math.max(0, Math.min(offset, this.duration)) : 0
    this.offset = !this.loopRange && clamped >= this.duration ? 0 : this.normalizeLoopPosition(clamped)
    // Extra scheduling headroom reduces rare start-time underruns/jitter.
    const scheduledStart = context.currentTime + 0.08
    this.scheduledStart = scheduledStart
    this.startedAt = scheduledStart - this.offset
    this.tracks.forEach((track) => {
      const channel = this.channels.get(track.id)
      if (!channel) return
      const source = context.createBufferSource()
      const trackDuration = track.buffer.length / track.buffer.sampleRate
      const startOffset = Math.max(0, Math.min(this.offset, trackDuration))
      source.buffer = track.buffer
      source.connect(channel.gain)
      if (this.loopRange) {
        source.loop = true
        source.loopStart = this.loopRange.start
        source.loopEnd = Math.min(this.loopRange.end, trackDuration)
      }
      source.onended = () => {
        if (channel.source !== source) return
        channel.source = undefined
        if (!this.loopRange && this.playing && [...this.channels.values()].every((entry) => !entry.source)) {
          this.stop()
        }
      }
      channel.source = source
      source.start(scheduledStart, startOffset)
    })
    this.playing = true
  }

  pause() {
    if (!this.playing) return
    this.offset = this.position
    this.stopSources()
    this.playing = false
  }

  stop() {
    this.stopSources()
    this.offset = 0
    this.scheduledStart = 0
    this.playing = false
  }

  seek(time: number) {
    if (!Number.isFinite(time)) return
    const target = Math.max(0, Math.min(time, this.duration))
    const wasPlaying = this.playing
    if (wasPlaying) this.pause()
    this.offset = target
    if (wasPlaying) this.play()
  }

  updateTrack(id: string, patch: Partial<Pick<TrackState, 'volume' | 'pan' | 'muted' | 'soloed'>>) {
    const track = this.tracks.find((item) => item.id === id)
    if (!track) return
    Object.assign(track, patch)
    this.applyMix()
  }

  removeTrack(id: string) {
    const channel = this.channels.get(id)
    if (!channel) return
    if (channel.source) {
      channel.source.onended = null
      try {
        channel.source.stop()
      } catch {
        // Source may have already stopped.
      }
      channel.source.disconnect()
    }
    channel.gain.disconnect()
    channel.panner.disconnect()
    this.channels.delete(id)
    this.tracks = this.tracks.filter((track) => track.id !== id)
    if (!this.tracks.length) {
      this._duration = 0
      this.loopRange = undefined
      this.stop()
      return
    }
    this._duration = Math.max(0, ...this.tracks.map((track) => track.buffer.duration))
    this.offset = Math.max(0, Math.min(this.offset, this._duration))
    if (this.loopRange) {
      const start = Math.max(0, Math.min(this.loopRange.start, this._duration))
      const end = Math.max(0, Math.min(this.loopRange.end, this._duration))
      this.loopRange = end - start >= 2 ? { start, end } : undefined
    }
    this.applyMix()
  }

  setMasterVolume(volume: number) {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1
    this.masterVolume = clamped
    if (this.master) {
      const now = this.ensureContext().currentTime
      this.master.gain.cancelScheduledValues(now)
      this.master.gain.setTargetAtTime(clamped, now, 0.01)
    }
  }

  setLoopRange(range?: { start: number; end: number }) {
    const position = this.position
    let nextRange: { start: number; end: number } | undefined
    if (range && Number.isFinite(range.start) && Number.isFinite(range.end)) {
      const maxEnd = this.duration > 0 ? this.duration : range.end
      const start = Math.max(0, Math.min(range.start, maxEnd))
      const end = Math.max(0, Math.min(range.end, maxEnd))
      if (end - start >= 2) nextRange = { start, end }
    }
    this.loopRange = nextRange
    if (!this.playing) return
    this.stopSources()
    this.playing = false
    this.offset = this.normalizeLoopPosition(position)
    this.play()
  }

  get position() {
    if (!this.playing) return Math.max(0, Math.min(this.offset, this.duration))
    const now = this.ensureContext().currentTime
    // Before the scheduled start time arrives, hold the start offset instead of
    // exposing a negative lookahead position.
    if (now < this.scheduledStart) return Math.max(0, Math.min(this.offset, this.duration))
    const position = Math.max(0, now - this.startedAt)
    if (this.loopRange && position >= this.loopRange.start) {
      return this.loopRange.start + ((position - this.loopRange.start) % (this.loopRange.end - this.loopRange.start))
    }
    return Math.min(position, this.duration)
  }

  get isPlaying() {
    return this.playing
  }

  get duration() {
    return this._duration
  }

  async renderMix(): Promise<StereoAudio | null> {
    if (!this.tracks.length) return null
    const sampleRate = 44_100
    const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(this.duration * sampleRate)), sampleRate)
    const master = offline.createGain()
    master.gain.value = this.masterVolume
    master.connect(offline.destination)
    const hasSolo = this.tracks.some((track) => track.soloed)
    this.tracks.forEach((track) => {
      const audible = hasSolo ? track.soloed : !track.muted
      if (!audible) return
      const source = offline.createBufferSource()
      source.buffer = track.buffer
      const gain = offline.createGain()
      gain.gain.value = track.volume
      const panner = offline.createStereoPanner()
      panner.pan.value = track.pan
      source.connect(gain).connect(panner).connect(master)
      source.start(0)
    })
    const rendered = await offline.startRendering()
    return {
      left: rendered.getChannelData(0).slice(),
      right: rendered.getChannelData(1).slice(),
      sampleRate,
    }
  }

  /** Idempotent teardown: a later mount (e.g. React StrictMode) recreates the context lazily. */
  destroy() {
    this.unload()
    const context = this.context
    this.context = undefined
    this.master = undefined
    if (context) void context.close().catch(() => undefined)
  }

  private ensureContext() {
    if (!this.context) {
      // 'playback' favors stable output over low latency, which helps avoid
      // the occasional underrun/jitter on some devices.
      this.context = new AudioContext({ latencyHint: 'playback' })
      this.master = this.context.createGain()
      this.master.gain.value = this.masterVolume
      this.master.connect(this.context.destination)
    }
    return this.context
  }

  private clearChannels() {
    this.stopSources()
    this.channels.forEach((channel) => {
      channel.gain.disconnect()
      channel.panner.disconnect()
    })
    this.channels.clear()
  }

  private stopSources() {
    this.channels.forEach((channel) => {
      if (channel.source) {
        channel.source.onended = null
        try {
          channel.source.stop()
        } catch {
          // Source may have already ended.
        }
        channel.source.disconnect()
        channel.source = undefined
      }
    })
  }

  private applyMix() {
    const hasSolo = this.tracks.some((track) => track.soloed)
    const context = this.ensureContext()
    const now = context.currentTime
    this.tracks.forEach((track) => {
      const channel = this.channels.get(track.id)
      if (!channel) return
      const audible = hasSolo ? track.soloed : !track.muted
      channel.gain.gain.cancelScheduledValues(now)
      channel.gain.gain.setTargetAtTime(audible ? track.volume : 0, now, 0.01)
      channel.panner.pan.cancelScheduledValues(now)
      channel.panner.pan.setTargetAtTime(track.pan, now, 0.01)
    })
  }

  private normalizeLoopPosition(position: number) {
    if (!this.loopRange || position < this.loopRange.end) return position
    return this.loopRange.start + ((position - this.loopRange.start) % (this.loopRange.end - this.loopRange.start))
  }
}
