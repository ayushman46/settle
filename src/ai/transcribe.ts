/**
 * "Speak to split", heard by NVIDIA: sends the recording to `POST /api/transcribe` with the names
 * of the people who may be meant, and gets the words back. Null whenever it doesn't work out
 * (offline, too slow, nothing usable): the caller then uses what the browser itself heard.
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

/** The words in `wav` (a 16 kHz mono WAV file), or null when they couldn't be written down. */
export async function transcribeRecording(wav: Uint8Array, hints: TranscribeHints, signal?: AbortSignal): Promise<string | null> {
  if (wav.length < 64 || wav.length > TRANSCRIBE_LIMITS.maxAudioBytes) return null
  const body: TranscribeRequest = { audio: toBase64(wav) }
  const people = hintNames(hints.people)
  if (people.length > 0) body.people = people
  if (hints.lang) body.lang = hints.lang
  const result = await callApi('/api/transcribe', { method: 'POST', body, headers: licenseHeaders(), timeoutMs: TRANSCRIBE_TIMEOUT_MS, signal })
  if (!result.ok || !isRecord(result.body) || typeof result.body.text !== 'string') return null
  const text = result.body.text.replace(/\s+/g, ' ').trim()
  return text === '' ? null : text
}
