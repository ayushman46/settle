import { describe, expect, it } from 'vitest'
import { createVoiceMeter, downsample, encodeWav, loudness, RECORD_RATE } from './recorder'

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
    // A steady fan: loud enough to pass the fixed floor at first, then learnt.
    for (let i = 0; i < 400; i++) meter.feed(0.03, 100)
    const before = meter.spokenMs
    for (let i = 0; i < 20; i++) meter.feed(0.03, 100)
    expect(meter.spokenMs).toBe(before)
    expect(meter.feed(0.25, 100)).toBe(true)
  })

  it('a dead microphone has no peak', () => {
    const meter = createVoiceMeter()
    meter.feed(0, 100)
    expect(meter.peak).toBe(0)
    expect(loudness(new Float32Array(10))).toBe(0)
    expect(loudness(tone(1000, 0.5))).toBeGreaterThan(0.3)
  })
})
