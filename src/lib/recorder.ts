/**
 * Records what's said into a small WAV file (16 kHz, mono) for "Speak to split": the recording is
 * what NVIDIA's audio model writes down, which gets names right where the browser's own speech
 * recognition doesn't. It also measures loudness as it goes, so the app can show that it's
 * hearing something and — where the browser can't tell us — notice when the speaker has stopped.
 * Nothing is kept: the recording lives in memory until it's sent, then it's gone.
 */

/** What the model takes: speech-quality sound. */
export const RECORD_RATE = 16_000
/** The longest recording that's sent (it has to fit in one request). */
export const MAX_RECORD_SECONDS = 75
/** Quieter than this (root mean square, 0…1) is silence, whatever the room. */
const QUIET_FLOOR = 0.012

/** Whether this browser can record at all. */
export function canRecord(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false
  const w = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown }
  return typeof navigator.mediaDevices?.getUserMedia === 'function' && (w.AudioContext !== undefined || w.webkitAudioContext !== undefined)
}

/**
 * Phones give the microphone to one listener at a time: the browser's speech recognition and a
 * recording can't both run (on Android the second one hears silence). There we record only.
 */
export function oneMicAtATime(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent))
}

/* ------------------------------------------------------------------ sound → WAV */

/** Averages `input` (at `fromRate`) down to `toRate`; returns it untouched when already there or lower. */
export function downsample(input: Float32Array, fromRate: number, toRate: number = RECORD_RATE): Float32Array {
  if (fromRate <= toRate) return input
  const ratio = fromRate / toRate
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let k = start; k < end; k++) sum += input[k] ?? 0
    out[i] = end > start ? sum / (end - start) : 0
  }
  return out
}

/** A 16-bit PCM mono WAV file. */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const tag = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i))
  }
  tag(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return bytes
}

/** Root mean square of a block of sound, 0…1. */
export function loudness(block: Float32Array): number {
  if (block.length === 0) return 0
  let sum = 0
  for (let i = 0; i < block.length; i++) sum += (block[i] ?? 0) ** 2
  return Math.sqrt(sum / block.length)
}

/**
 * Follows a stream of loudness readings and says when someone is speaking. The room's own noise
 * is learnt as it goes (the quietest it has been lately), so a fan or a café doesn't read as speech.
 */
export function createVoiceMeter() {
  let floor = QUIET_FLOOR
  let spokenMs = 0
  let quietMs = 0
  let peak = 0
  return {
    /** One block of sound, `ms` long, this loud. Returns true while it's speech. */
    feed(level: number, ms: number): boolean {
      peak = Math.max(peak, level)
      // The floor drops fast to a quieter reading and creeps up slowly.
      floor = level < floor ? level * 0.5 + floor * 0.5 : floor * 0.995 + level * 0.005
      const speaking = level > Math.max(QUIET_FLOOR, floor * 2.6)
      if (speaking) {
        spokenMs += ms
        quietMs = 0
      } else {
        quietMs += ms
      }
      return speaking
    },
    /** How long someone has spoken in all. */
    get spokenMs() {
      return spokenMs
    },
    /** How long it has been quiet since the last speech (or since the start). */
    get quietMs() {
      return quietMs
    },
    /** The loudest it has been: 0 means the microphone gave nothing at all. */
    get peak() {
      return peak
    },
  }
}

/* ------------------------------------------------------------------ recording */

export interface MicRecording {
  /** Stops and hands over the recording as a WAV file; null when there's nothing worth sending. */
  finish(): Uint8Array | null
  /** Stops and throws the recording away. */
  cancel(): void
  /** 0…1, how loud it is right now (for a level meter). */
  level(): number
  /** Seconds recorded so far. */
  seconds(): number
  /** How long someone has spoken, and how long it's been quiet since. */
  spokenMs(): number
  quietMs(): number
  /** False when the microphone has given only silence (another listener has it). */
  heardAnything(): boolean
}

interface AudioWindow {
  AudioContext?: typeof AudioContext
  webkitAudioContext?: typeof AudioContext
}

/**
 * Starts recording from the microphone. Rejects when the user says no, or there is no microphone.
 * `onBlock` runs a few times a second with the recording so far, for meters and end-of-speech.
 */
export async function startRecording(onBlock?: (rec: MicRecording) => void): Promise<MicRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  })
  const w = window as unknown as AudioWindow
  const Context = w.AudioContext ?? w.webkitAudioContext
  if (!Context) {
    stream.getTracks().forEach((track) => track.stop())
    throw new Error('No AudioContext')
  }
  const context = new Context()
  void context.resume().catch(() => undefined)
  const source = context.createMediaStreamSource(stream)
  // A script processor is the one recorder every browser has; an audio worklet would need its own file.
  const processor = context.createScriptProcessor(4096, 1, 1)
  const mute = context.createGain()
  mute.gain.value = 0
  const rate = context.sampleRate
  const maxSamples = Math.floor(MAX_RECORD_SECONDS * RECORD_RATE)
  const blocks: Float32Array[] = []
  const meter = createVoiceMeter()
  let samples = 0
  let now = 0
  let done = false

  const close = (): void => {
    if (done) return
    done = true
    processor.onaudioprocess = null
    try {
      source.disconnect()
      processor.disconnect()
      mute.disconnect()
    } catch {
      // Already disconnected.
    }
    stream.getTracks().forEach((track) => track.stop())
    void context.close().catch(() => undefined)
  }

  const rec: MicRecording = {
    finish() {
      close()
      // Too long to send, nothing said, or a dead microphone: there's no recording to use.
      if (samples === 0 || samples > maxSamples || meter.spokenMs < 250 || meter.peak === 0) return null
      const all = new Float32Array(samples)
      let at = 0
      for (const block of blocks) {
        all.set(block, at)
        at += block.length
      }
      return encodeWav(all, Math.min(rate, RECORD_RATE))
    },
    cancel: close,
    level: () => now,
    seconds: () => samples / Math.min(rate, RECORD_RATE),
    spokenMs: () => meter.spokenMs,
    quietMs: () => meter.quietMs,
    heardAnything: () => meter.peak > 0,
  }

  processor.onaudioprocess = (event) => {
    if (done) return
    const input = event.inputBuffer.getChannelData(0)
    const level = loudness(input)
    now = level
    meter.feed(level, (input.length / rate) * 1000)
    // Past the limit the sound is still measured (for the end of speech) but no longer kept.
    if (samples <= maxSamples) {
      const block = downsample(new Float32Array(input), rate)
      blocks.push(block)
      samples += block.length
    }
    onBlock?.(rec)
  }
  source.connect(processor)
  processor.connect(mute)
  mute.connect(context.destination)
  return rec
}
