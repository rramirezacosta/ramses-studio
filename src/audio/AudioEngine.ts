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
  private channels = new Map<string, Channel>()
  private tracks: TrackState[] = []
  private startedAt = 0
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
      const context = this.ensureContext()
      const buffer = context.createBuffer(
        decoded.numberOfChannels,
        decoded.channels[0]?.length ?? 0,
        decoded.sampleRate,
      )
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
    this.tracks = tracks
    this.channels.clear()
    const context = this.ensureContext()
    const master = this.master!
    tracks.forEach((track) => {
      const gain = context.createGain()
      const panner = context.createStereoPanner()
      gain.connect(panner).connect(master)
      this.channels.set(track.id, { gain, panner })
    })
    this._duration = Math.max(0, ...tracks.map((track) => track.buffer.duration))
    this.applyMix()
  }

  play(offset = this.offset) {
    if (this.playing || !this.tracks.length) return
    const context = this.ensureContext()
    void context.resume()
    this.offset = Math.min(offset, this.duration)
    this.offset = this.normalizeLoopPosition(this.offset)
    // Extra scheduling headroom reduces rare start-time underruns/jitter.
    const scheduledStart = context.currentTime + 0.08
    this.startedAt = scheduledStart - this.offset
    this.tracks.forEach((track) => {
      const channel = this.channels.get(track.id)!
      const source = context.createBufferSource()
      const trackDuration = track.buffer.length / track.buffer.sampleRate
      const startOffset = Math.min(this.offset, trackDuration)
      source.buffer = track.buffer
      source.connect(channel.gain)
      if (this.loopRange) {
        source.loop = true
        source.loopStart = this.loopRange.start
        source.loopEnd = this.loopRange.end
      }
      source.onended = () => {
        if (!this.loopRange && channel.source === source && this.position >= this.duration) this.stop()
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
    this.playing = false
  }

  seek(time: number) {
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
      channel.source.stop()
      channel.source.disconnect()
    }
    channel.gain.disconnect()
    channel.panner.disconnect()
    this.channels.delete(id)
    this.tracks = this.tracks.filter((track) => track.id !== id)
    if (!this.tracks.length) {
      this._duration = 0
      this.stop()
      return
    }
    this._duration = Math.max(0, ...this.tracks.map((track) => track.buffer.duration))
    this.applyMix()
  }

  setMasterVolume(volume: number) {
    if (this.master) this.master.gain.setTargetAtTime(volume, this.ensureContext().currentTime, 0.01)
  }

  setLoopRange(range?: { start: number; end: number }) {
    const position = this.position
    this.loopRange = range && range.end - range.start >= 2 ? range : undefined
    if (!this.playing) return
    this.stopSources()
    this.playing = false
    this.offset = this.normalizeLoopPosition(position)
    this.play()
  }

  get position() {
    if (!this.playing) return this.offset
    const position = this.ensureContext().currentTime - this.startedAt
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
    master.gain.value = this.master?.gain.value ?? 1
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
    this.stop()
    const context = this.context
    this.context = undefined
    this.master = undefined
    this.channels.clear()
    if (context) void context.close().catch(() => undefined)
  }

  private ensureContext() {
    if (!this.context) {
      // 'playback' favors stable output over low latency, which helps avoid
      // the occasional underrun/jitter on some devices.
      this.context = new AudioContext({ latencyHint: 'playback' })
      this.master = this.context.createGain()
      this.master.connect(this.context.destination)
    }
    return this.context
  }

  private stopSources() {
    this.channels.forEach((channel) => {
      if (channel.source) {
        channel.source.onended = null
        channel.source.stop()
        channel.source.disconnect()
        channel.source = undefined
      }
    })
  }

  private applyMix() {
    const hasSolo = this.tracks.some((track) => track.soloed)
    const context = this.ensureContext()
    this.tracks.forEach((track) => {
      const channel = this.channels.get(track.id)
      if (!channel) return
      const audible = hasSolo ? track.soloed : !track.muted
      channel.gain.gain.setTargetAtTime(audible ? track.volume : 0, context.currentTime, 0.01)
      channel.panner.pan.setTargetAtTime(track.pan, context.currentTime, 0.01)
    })
  }

  private normalizeLoopPosition(position: number) {
    if (!this.loopRange || position < this.loopRange.end) return position
    return this.loopRange.start + ((position - this.loopRange.start) % (this.loopRange.end - this.loopRange.start))
  }
}
