import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVoiceMeter, downsample, encodeWav, loudness, oneMicAtATime, RECORD_RATE } from './recorder'

const tone = (samples: number, amplitude: number) => Float32Array.from({ length: samples }, (_, i) => amplitude * Math.sin(i / 3))

describe('downsample', () => {
  it('brings 48 kHz sound down to 16 kHz by averaging', () => {
    const out = downsample(Float32Array.from({ length: 48_000 }, () => 0.5), 48_000)
    expect(out).toHaveLength(RECORD_RATE)
    expect(out[100]).toBeCloseTo(0.5, 5)
  })

  it('leaves sound that is already at (or under) the rate alone', () => {
    const input = tone(800, 0.3)
    expect(downsample(input, 16_000)).toBe(input)
    expect(downsample(input, 8_000)).toBe(input)
  })
})

describe('encodeWav', () => {
  it('writes a 16-bit mono PCM WAV file', () => {
    const bytes = encodeWav(Float32Array.from([0, 1, -1, 2]), 16_000)
    const view = new DataView(bytes.buffer)
    const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint32(28, true)).toBe(32_000)
    expect(view.getUint32(40, true)).toBe(8)
    // Loud sound is clipped, not wrapped around.
    expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([0, 32767, -32768, 32767])
  })
})

describe('createVoiceMeter', () => {
  it('counts speech, and the quiet after it', () => {
    const meter = createVoiceMeter()
    for (let i = 0; i < 5; i++) expect(meter.feed(0.002, 100)).toBe(false)
    expect(meter.spokenMs).toBe(0)
    for (let i = 0; i < 8; i++) expect(meter.feed(0.2, 100)).toBe(true)
    expect(meter.spokenMs).toBe(800)
    expect(meter.quietMs).toBe(0)
    for (let i = 0; i < 20; i++) meter.feed(0.002, 100)
    expect(meter.quietMs).toBe(2000)
    expect(meter.peak).toBeCloseTo(0.2)
  })

  it('learns a noisy room, so its hum is not speech', () => {
    const meter = createVoiceMeter()
    // A steady fan, louder than the fixed floor: never speech.
    for (let i = 0; i < 50; i++) expect(meter.feed(0.03, 100)).toBe(false)
    expect(meter.spokenMs).toBe(0)
    expect(meter.feed(0.25, 100)).toBe(true)
  })

  it('a long sentence stays speech to the end (the floor does not rise with the voice)', () => {
    const meter = createVoiceMeter()
    meter.feed(0.003, 85)
    // 40 seconds of talking with short gaps between words.
    for (let i = 0; i < 470; i++) meter.feed(i % 6 === 5 ? 0.004 : 0.12, 85)
    expect(meter.feed(0.12, 85)).toBe(true)
    // A quiet voice at the end of it still counts.
    expect(meter.feed(0.04, 85)).toBe(true)
    expect(meter.quietMs).toBe(0)
  })

  it('a dead microphone has no peak', () => {
    const meter = createVoiceMeter()
    meter.feed(0, 100)
    expect(meter.peak).toBe(0)
    expect(loudness(new Float32Array(10))).toBe(0)
    expect(loudness(tone(1000, 0.5))).toBeGreaterThan(0.3)
  })
})

describe('oneMicAtATime', () => {
  const as = (userAgent: string, touch = 0) => {
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints: touch })
  }
  afterEach(() => vi.unstubAllGlobals())

  it('is false only on desktop Chrome and Edge, which share the microphone', () => {
    as('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36')
    expect(oneMicAtATime()).toBe(false)
    as('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0')
    expect(oneMicAtATime()).toBe(false)
  })

  it.each([
    ['Android Chrome', 'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36', 5],
    ['iPhone Safari', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 5],
    ['iPad asking for the desktop site', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 5],
    ['desktop Safari', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 0],
    ['desktop Firefox', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0', 0],
  ])('is true on %s', (_, userAgent, touch) => {
    as(userAgent, touch)
    expect(oneMicAtATime()).toBe(true)
  })

  it('is true for a phone asking for the desktop site: touch, and no mouse', () => {
    as('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36', 5)
    vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)' }) })
    expect(oneMicAtATime()).toBe(true)
  })
})
