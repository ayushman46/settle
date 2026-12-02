import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRANSCRIBE_LIMITS } from '../../shared/api'
import { toBase64, transcribeRecording } from './transcribe'

const fetchMock = vi.fn<typeof fetch>()
const wav = new Uint8Array(400).fill(7)
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('transcribeRecording', () => {
  it('sends the recording with who may be named, and returns the words', async () => {
    fetchMock.mockResolvedValueOnce(answer({ text: '  Dinner 2400   with Nikhil ', model: 'm' }))
    const result = await transcribeRecording(wav, { people: ['Nikhil Rao', ' nikhil rao ', '', 'Pooja'], lang: 'en-IN' })
    expect(result).toEqual({ ok: true, text: 'Dinner 2400 with Nikhil' })
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('/api/transcribe')
    expect(JSON.parse(String(init?.body))).toEqual({ audio: toBase64(wav), people: ['Nikhil Rao', 'Pooja'], lang: 'en-IN' })
  })

  it('encodes any bytes as base64, in chunks', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256)
    expect(Uint8Array.from(atob(toBase64(bytes)), (ch) => ch.charCodeAt(0))).toEqual(bytes)
  })

  it.each([
    ['no words could be made out', () => answer({ error: { code: 'unreadable', message: 'x' } }, 422), 'unreadable'],
    ['an empty answer', () => answer({ text: '   ', model: 'm' }), 'unreadable'],
    ['the service is limited', () => answer({ error: { code: 'rate_limited', message: 'x' } }, 429), 'busy'],
    ['the service is down', () => answer({ error: { code: 'upstream_error', message: 'x' } }, 502), 'busy'],
  ] as const)('says why it failed: %s', async (_, reply, reason) => {
    fetchMock.mockResolvedValueOnce(reply())
    expect(await transcribeRecording(wav, { people: [] })).toEqual({ ok: false, reason })
  })

  it('says there is no connection when the request never gets an answer', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await transcribeRecording(wav, { people: [] })).toEqual({ ok: false, reason: 'network' })
  })

  it('never sends a recording that is empty or too big', async () => {
    expect(await transcribeRecording(new Uint8Array(10), { people: [] })).toEqual({ ok: false, reason: 'unreadable' })
    expect(await transcribeRecording(new Uint8Array(TRANSCRIBE_LIMITS.maxAudioBytes + 1), { people: [] })).toEqual({ ok: false, reason: 'unreadable' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
