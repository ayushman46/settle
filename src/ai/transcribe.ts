/**
 * "Speak to split", heard by NVIDIA: sends the recording to `POST /api/transcribe` with the names
 * of the people who may be meant, and gets the words back. When it doesn't work out it says why
 * (no connection, the service is busy, or the words couldn't be made out): the caller uses what
 * the browser itself heard when it has that, and otherwise says the right thing.
 */
import { TRANSCRIBE_BUDGET_MS, TRANSCRIBE_LIMITS, type TranscribeRequest, type VoiceLang } from '../../shared/api'
import { callApi, isRecord } from '../api/http'
import { licenseHeaders } from '../pro/store'

/** The client waits a little longer than the server's own budget. */
export const TRANSCRIBE_TIMEOUT_MS = TRANSCRIBE_BUDGET_MS + 4_000

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(binary)
}

/** Names for the server: tidied, once each, within its limits. */
function hintNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    if (out.length >= TRANSCRIBE_LIMITS.maxPeople) break
    const name = raw.replace(/\s+/g, ' ').trim()
    const key = name.toLowerCase()
    if (!name || Array.from(name).length > TRANSCRIBE_LIMITS.maxNameChars || seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

export interface TranscribeHints {
  /** Who may be named: the group's members, or the user's people. */
  people: readonly string[]
  lang?: VoiceLang
}

/**
 * Why a recording wasn't written down: `network` no connection · `busy` the service is slow,
 * limited or down · `unreadable` it answered, but there were no words to make out.
 */
export type TranscribeFailure = 'network' | 'busy' | 'unreadable'

export type Transcribed = { ok: true; text: string } | { ok: false; reason: TranscribeFailure }

/** The words in `wav` (a 16 kHz mono WAV file), or why they couldn't be written down. */
export async function transcribeRecording(wav: Uint8Array, hints: TranscribeHints, signal?: AbortSignal): Promise<Transcribed> {
  if (wav.length < 64 || wav.length > TRANSCRIBE_LIMITS.maxAudioBytes) return { ok: false, reason: 'unreadable' }
  const body: TranscribeRequest = { audio: toBase64(wav) }
  const people = hintNames(hints.people)
  if (people.length > 0) body.people = people
  if (hints.lang) body.lang = hints.lang
  const result = await callApi('/api/transcribe', { method: 'POST', body, headers: licenseHeaders(), timeoutMs: TRANSCRIBE_TIMEOUT_MS, signal })
  if (!result.ok) {
    if (result.kind === 'network') return { ok: false, reason: 'network' }
    if (result.kind === 'http' && (result.code === 'unreadable' || result.code === 'bad_request')) return { ok: false, reason: 'unreadable' }
    return { ok: false, reason: 'busy' }
  }
  const text = isRecord(result.body) && typeof result.body.text === 'string' ? result.body.text.replace(/\s+/g, ' ').trim() : ''
  return text === '' ? { ok: false, reason: 'unreadable' } : { ok: true, text }
}
