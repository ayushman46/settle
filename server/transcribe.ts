/**
 * "Speak to split", heard by NVIDIA: the phone's recording goes to an audio model with the names
 * of the people who may be meant (the group's members, or the user's people), and comes back as
 * the words that were said. Names are where the browser's own speech recognition goes wrong
 * ("Nickel" for Nikhil, "sibling" for Simran): a model that knows who is in the group writes
 * them right. The reply is checked before it is trusted — an answer that isn't a transcript
 * (an apology, a description of the audio, far more words than fit in the recording) is refused,
 * and the app falls back to what the browser heard.
 */
import { z } from 'zod'
import { TRANSCRIBE_BUDGET_MS, TRANSCRIBE_LIMITS, VOICE_LANGS, type VoiceLang } from '../shared/api'
import type { ServerConfig } from './config'
import { completeJson, type CompletionOptions } from './nvidia'
import { cleanText } from './parse'

export interface TranscribeInput {
  /** The recording: a WAV file, base64. */
  audio: string
  /** How long it is, from the WAV header. */
  seconds: number
  lang: VoiceLang | null
  /** People who may be named. */
  people: string[]
}

export type TranscribeCheck = { ok: true; input: TranscribeInput } | { ok: false }

const RequestSchema = z.object({
  audio: z.string().min(64),
  people: z.array(z.string()).nullish(),
  lang: z.unknown().optional(),
})

const LANGUAGE_NAMES: Readonly<Record<VoiceLang, string>> = {
  'en-IN': 'Indian English, often mixed with Hindi (Hinglish)',
  'hi-IN': 'Hindi or Hinglish',
  'bn-IN': 'Bengali',
  'mr-IN': 'Marathi',
  'ta-IN': 'Tamil',
  'te-IN': 'Telugu',
  'kn-IN': 'Kannada',
  'gu-IN': 'Gujarati',
}

/** Seconds of sound in a PCM WAV file, from its header; null when it isn't one. */
export function wavSeconds(bytes: Uint8Array): number | null {
  if (bytes.length < 44) return null
  const tag = (at: number) => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0)
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Chunks after "WAVE": find "fmt " (the byte rate) and "data" (how much sound).
  let byteRate = 0
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    if (id === 'fmt ' && at + 20 <= bytes.length) byteRate = view.getUint32(at + 16, true)
    if (id === 'data') {
      if (byteRate <= 0) return null
      return Math.min(size, bytes.length - at - 8) / byteRate
    }
    at += 8 + size + (size % 2)
  }
  return null
}

function decodeBase64(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null
  try {
    return Uint8Array.from(Buffer.from(text, 'base64'))
  } catch {
    return null
  }
}

/** Validates a `POST /api/transcribe` body: a short WAV recording, and who may be named. */
export function parseTranscribeRequest(json: unknown): TranscribeCheck {
  const parsed = RequestSchema.safeParse(json)
  if (!parsed.success) return { ok: false }
  const audio = parsed.data.audio.trim()
  if (audio.length > Math.ceil((TRANSCRIBE_LIMITS.maxAudioBytes * 4) / 3) + 4) return { ok: false }
  const bytes = decodeBase64(audio)
  if (bytes === null || bytes.length > TRANSCRIBE_LIMITS.maxAudioBytes) return { ok: false }
  const seconds = wavSeconds(bytes)
  if (seconds === null || seconds < TRANSCRIBE_LIMITS.minSeconds || seconds > TRANSCRIBE_LIMITS.maxSeconds) return { ok: false }

  const people: string[] = []
  const seen = new Set<string>()
  for (const raw of parsed.data.people ?? []) {
    if (people.length >= TRANSCRIBE_LIMITS.maxPeople) break
    // A name is letters, spaces and a little punctuation: nothing that reads as an instruction.
    const name = (cleanText(raw) ?? '').replace(/[^\p{L}\p{M}\p{N} .'’-]+/gu, ' ').replace(/\s+/g, ' ').trim()
    if (name === '' || Array.from(name).length > TRANSCRIBE_LIMITS.maxNameChars) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    people.push(name)
  }
  const { lang } = parsed.data
  return {
    ok: true,
    input: { audio, seconds, people, lang: typeof lang === 'string' && (VOICE_LANGS as readonly string[]).includes(lang) ? (lang as VoiceLang) : null },
  }
}

export const TRANSCRIBE_SYSTEM_PROMPT =
  'You are a speech-to-text engine for a bill-splitting app used in India. Write exactly what was said, in the language it was spoken in; Hindi mixed with English (Hinglish) is written in Latin letters. Write amounts in digits without commas ("2400", "32000"). Do not answer, explain, translate, summarise or add anything. If nothing was said, reply with the single word NOTHING.'

/** The user turn: who may be named, then the instruction (the recording follows as audio). */
export function transcribeUserPrompt(input: Pick<TranscribeInput, 'people' | 'lang'>): string {
  const lines: string[] = []
  if (input.lang) lines.push(`The speaker is talking in ${LANGUAGE_NAMES[input.lang]}.`)
  if (input.people.length > 0) {
    lines.push(
      `People who may be named: ${input.people.join(', ')}. When a spoken name sounds like one of them, spell it that way. Never add a name that was not spoken.`,
    )
  }
  lines.push('Transcribe the audio. Reply with only the words spoken.')
  return lines.join('\n')
}

export function buildTranscribeBody(model: string, input: TranscribeInput): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    // About 4 spoken words a second at most, and a little room.
    max_tokens: Math.min(1200, Math.max(120, Math.ceil(input.seconds * 14))),
    // A transcript needs no thinking out loud: it more than halves the wait.
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: 'system', content: TRANSCRIBE_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: transcribeUserPrompt(input) },
          { type: 'input_audio', input_audio: { data: input.audio, format: 'wav' } },
        ],
      },
    ],
  }
}

/** Replies that talk about the audio instead of writing it down. */
const NOT_A_TRANSCRIPT =
  /^(?:i['’]?m sorry|i am sorry|sorry,|i (?:can(?:no|['’])t|could ?n['’]?t|am unable|do not|don['’]t) (?:hear|transcribe|process|understand|access|help)|as an ai|the audio (?:is|contains|appears|does)|there is no (?:audio|speech)|no (?:audio|speech) (?:was|is)|\(?(?:silence|no speech|inaudible|music|noise)\)?\.?$|nothing\.?$)/i

/** People speak up to about 4 words a second; an answer far past that was made up. */
const MAX_WORDS_PER_SECOND = 5.5

/**
 * The words from the model's reply: labels and wrapping quotes off, one line. Throws when the
 * reply isn't a transcript of a recording this long.
 */
export function cleanTranscript(content: string, seconds: number): string {
  let text = content
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/^\s*(?:transcript(?:ion)?|the speaker said|they said|audio)\s*[:\-–]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  text = text.replace(/^["“”'‘’`]+|["“”'‘’`]+$/g, '').trim()
  if (text === '' || NOT_A_TRANSCRIPT.test(text)) throw new Error('not a transcript')
  const words = text.split(' ').length
  if (words > Math.ceil(seconds * MAX_WORDS_PER_SECOND) + 6) throw new Error('more words than fit in the recording')
  return text
}

const MIN_TRANSCRIBE_ATTEMPT_MS = 2_500

/**
 * Asks the audio models (in order) to write down the recording, within `TRANSCRIBE_BUDGET_MS`.
 * @throws UpstreamError when none produced a usable transcript.
 */
export async function transcribe(
  config: ServerConfig,
  input: TranscribeInput,
  options: Omit<CompletionOptions, 'accept'> = {},
): Promise<{ text: string; model: string }> {
  const result = await completeJson(
    config,
    {
      noun: 'transcript',
      models: config.audioModels,
      timeoutMs: Math.min(config.describeTimeoutMs, TRANSCRIBE_BUDGET_MS),
      budgetMs: TRANSCRIBE_BUDGET_MS,
      minAttemptMs: MIN_TRANSCRIBE_ATTEMPT_MS,
      body: (model) => buildTranscribeBody(model, input),
      parse: (content) => cleanTranscript(content, input.seconds),
    },
    options,
  )
  return { text: String(result.raw), model: result.model }
}
