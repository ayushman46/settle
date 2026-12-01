import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Mic, Square } from 'lucide-react'
import { findNumberPhrases, normalizeNumberWords } from '../../../shared/numberWords'
import { repairSpokenText } from '../../../shared/spoken'
import { Button } from '../../components'
import type { Friend } from '../../domain/types'
import { useT } from '../../i18n'
import { canRecord, MAX_RECORD_SECONDS, oneMicAtATime, startRecording, type MicRecording } from '../../lib/recorder'
import { bestTranscript, isSpeechSupported, useSpeech, type SpeechErrorCode } from '../../lib/speech'
import type { HeardNumber } from './describeView'
import { LiveDashboard } from './LiveDashboard'
import { pauseToEnd } from './livePreview'
import type { Nicknames } from './nicknames'
import { voiceLanguage, type VoiceLang } from './voiceLanguages'
import styles from './VoiceInput.module.css'

export interface VoiceHeard {
  /** What was said, number words turned into digits ("2500 ka dinner …"). */
  text: string
  /** Each number phrase that was rewritten, as spoken. */
  heard: HeardNumber[]
  /** Other ways the recogniser heard it (tidied the same way), for "Not what you said?". */
  alternatives: string[]
  /** The recording itself (a WAV file), when there is one: NVIDIA writes it down more exactly. */
  audio?: Uint8Array
}

/** What was said, tidied: number words as digits, speech recognition's slips undone. */
export function tidySpoken(said: string): string {
  return repairSpokenText(normalizeNumberWords(said))
}

/** Each number phrase in what was said, as spoken ("dhai hazaar" → 2500), for the "Heard …" chips. */
export function numbersHeard(said: string): HeardNumber[] {
  return findNumberPhrases(said).map((span) => ({ text: span.text, value: span.value }))
}

/** Quiet this long after speaking ends a recording (there are no words yet to judge the pause by). */
const RECORD_END_QUIET_MS = 3_000
/** Nothing said for this long: stop and say so. */
const RECORD_NO_SPEECH_MS = 9_000

export interface VoiceInputProps {
  lang: VoiceLang
  /** Opens the "Speak in" sheet. */
  onLanguage: () => void
  onResult: (heard: VoiceHeard) => void
  onError: (code: SpeechErrorCode) => void
  /** Listening ended with nothing heard (stopped, or cancelled): back to typing. */
  onDone: () => void
  /** For the live check: your people (without you), the nicknames you've taught, your currency. */
  people?: readonly Friend[]
  nicknames?: Nicknames
  currency?: string
}

const NO_PEOPLE: readonly Friend[] = []
const NO_NICKNAMES: Nicknames = {}

/**
 * The listening panel inside "Just say it" (loaded on the first tap of a mic): "Listening…" with
 * the language, a live check of what's been heard so far (the words, with amounts and names lit
 * up, and the total, payer, people and split as understood), Stop (Escape too) and an example in
 * that language. Listening starts as it appears and ends on a pause, Stop, 90 s, or when it goes away.
 */
export default function VoiceInput(props: VoiceInputProps) {
  // Phones give the microphone to one listener at a time, and some browsers have no speech
  // recognition at all: there the recording alone is taken, and NVIDIA writes it down.
  const [recordOnly] = useState(() => canRecord() && (oneMicAtATime() || !isSpeechSupported()))
  return recordOnly ? <HearInput {...props} /> : <LiveInput {...props} />
}

/** Listening with the browser's speech recognition (the words appear live), recording alongside where that's possible. */
function LiveInput({ lang, onLanguage, onResult, onError, onDone, people = NO_PEOPLE, nicknames = NO_NICKNAMES, currency = 'INR' }: VoiceInputProps) {
  const t = useT()
  const speech = useSpeech(lang, { silenceFor: (heard) => pauseToEnd(heard, people, nicknames, currency) })
  const { start, stop, status, result, error } = speech
  const language = voiceLanguage(lang)
  const latest = useRef({ onResult, onError, onDone })
  useEffect(() => {
    latest.current = { onResult, onError, onDone }
  })

  // Listen as soon as the panel is up (and again in a newly picked language).
  useEffect(() => {
    start()
  }, [start])

  // The same words, recorded: a better transcript comes from the recording once it ends.
  const recording = useRef<MicRecording | null>(null)
  useEffect(() => {
    if (!canRecord()) return
    let gone = false
    void startRecording()
      .then((rec) => {
        if (gone) rec.cancel()
        else recording.current = rec
      })
      .catch(() => undefined)
    return () => {
      gone = true
      recording.current?.cancel()
      recording.current = null
    }
  }, [])

  // The outcome goes to the sheet once the recogniser has finished.
  const wasListening = useRef(false)
  useEffect(() => {
    if (status === 'listening') {
      wasListening.current = true
      return
    }
    if (!wasListening.current) return
    wasListening.current = false
    const audio = recording.current?.finish() ?? undefined
    recording.current = null
    if (status === 'done' && result) {
      const tidy = tidySpoken
      const best = bestTranscript(result, tidy)
      const heard = findNumberPhrases(best).map((span) => ({ text: span.text, value: span.value }))
      const text = tidy(best)
      const alternatives = [...new Set(result.alternatives.map(tidy))].filter((alt) => alt !== text && alt.trim() !== '').slice(0, 3)
      latest.current.onResult({ text, heard, alternatives, ...(audio ? { audio } : {}) })
    } else if (audio && error !== 'blocked') {
      // The browser made nothing of it, but there's a recording with speech in it.
      latest.current.onResult({ text: '', heard: [], alternatives: [], audio })
    } else if (status === 'error' && error) {
      latest.current.onError(error)
    } else {
      latest.current.onDone()
    }
  }, [status, result, error])

  // Escape stops listening (and doesn't close the sheet).
  useEffect(() => {
    if (status !== 'listening') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      stop()
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [status, stop])

  const listening = status === 'listening'

  return (
    <section className={styles.panel} aria-label={t('voice.listen.aria', { language: language.name })}>
      <p className="visually-hidden" role="status">
        {listening ? t('voice.listen.aria', { language: language.name }) : ''}
      </p>
      <div className={styles.head}>
        <p className={styles.title}>
          <span className={styles.dot} aria-hidden="true">
            <Mic strokeWidth={2.5} />
          </span>
          {t('voice.listen.title')}
        </p>
        <button
          type="button"
          className={styles.language}
          aria-haspopup="dialog"
          onClick={onLanguage}
        >
          <span lang={lang} aria-hidden="true">{language.native}</span>
          <span className="visually-hidden">{t('voice.listen.language.aria', { native: language.native, language: language.name })}</span>
          <ChevronDown aria-hidden="true" strokeWidth={2.5} />
        </button>
      </div>

      <p className="visually-hidden">{speech.interim ? `“${speech.interim}…”` : ''}</p>
      <LiveDashboard text={speech.interim} live={speech.live} people={people} nicknames={nicknames} currency={currency} />

      <Button size="sm" variant="secondary" iconStart={<Square />} onClick={stop} disabled={!listening} className={styles.stop}>
        {t('voice.listen.stop.cta')}
      </Button>

      <p className={styles.tip}>
        {t('voice.listen.tip')}{' '}
        <span lang={lang} className={styles.example}>
          “{language.example}”
        </span>
        .
      </p>
    </section>
  )
}

/**
 * Listening by recording alone (phones, and browsers without speech recognition): a level meter
 * shows it's hearing you, it ends on a pause after speech, on Stop or at the limit, and the
 * recording is handed over to be written down.
 */
function HearInput({ lang, onLanguage, onResult, onError, onDone }: VoiceInputProps) {
  const t = useT()
  const language = voiceLanguage(lang)
  const latest = useRef({ onResult, onError, onDone })
  useEffect(() => {
    latest.current = { onResult, onError, onDone }
  })
  const recording = useRef<MicRecording | null>(null)
  const [listening, setListening] = useState(false)
  const [level, setLevel] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const ended = useRef(false)

  const end = useRef((_how: 'pause' | 'stop' | 'silent'): void => undefined)
  useEffect(() => {
    end.current = (how) => {
      if (ended.current) return
      ended.current = true
      const rec = recording.current
      recording.current = null
      setListening(false)
      if (!rec) return latest.current.onDone()
      const audio = rec.finish()
      if (audio) latest.current.onResult({ text: '', heard: [], alternatives: [], audio })
      else if (how === 'stop' && rec.spokenMs() === 0) latest.current.onDone()
      else latest.current.onError('no_speech')
    }
  })

  useEffect(() => {
    let gone = false
    ended.current = false
    void startRecording((rec) => {
      if (gone || ended.current) return
      setLevel(rec.level())
      setSeconds(Math.floor(rec.seconds()))
      if (rec.spokenMs() >= 400 && rec.quietMs() >= RECORD_END_QUIET_MS) end.current('pause')
      else if (rec.spokenMs() < 250 && rec.seconds() * 1000 >= RECORD_NO_SPEECH_MS) end.current('silent')
      else if (rec.seconds() >= MAX_RECORD_SECONDS - 1) end.current('pause')
    })
      .then((rec) => {
        if (gone) return rec.cancel()
        recording.current = rec
        setListening(true)
      })
      .catch((error: unknown) => {
        if (gone) return
        const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : null
        latest.current.onError(name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : name === 'NotFoundError' || name === 'NotReadableError' ? 'no_mic' : 'other')
      })
    return () => {
      gone = true
      recording.current?.cancel()
      recording.current = null
    }
  }, [lang])

  // Escape stops listening (and doesn't close the sheet).
  useEffect(() => {
    if (!listening) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      end.current('stop')
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [listening])

  // Five bars that rise with the voice (loudness is tiny numbers: stretch it to fill).
  const loud = Math.min(1, Math.sqrt(level) * 2.2)
  return (
    <section className={styles.panel} aria-label={t('voice.listen.aria', { language: language.name })}>
      <p className="visually-hidden" role="status">
        {listening ? t('voice.listen.aria', { language: language.name }) : ''}
      </p>
      <div className={styles.head}>
        <p className={styles.title}>
          <span className={styles.dot} aria-hidden="true">
            <Mic strokeWidth={2.5} />
          </span>
          {t('voice.hear.title')}
        </p>
        <button type="button" className={styles.language} aria-haspopup="dialog" onClick={onLanguage}>
          <span lang={lang} aria-hidden="true">{language.native}</span>
          <span className="visually-hidden">{t('voice.listen.language.aria', { native: language.native, language: language.name })}</span>
          <ChevronDown aria-hidden="true" strokeWidth={2.5} />
        </button>
      </div>

      <div className={styles.meter} role="img" aria-label={t('voice.hear.aria', { seconds })}>
        {[0.55, 0.8, 1, 0.8, 0.55].map((weight, i) => (
          <span key={i} className={styles.meterBar} style={{ transform: `scaleY(${Math.max(0.12, loud * weight).toFixed(2)})` }} />
        ))}
        <span className={styles.meterTime}>
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
      </div>

      <Button size="sm" variant="secondary" iconStart={<Square />} onClick={() => end.current('stop')} disabled={!listening} className={styles.stop}>
        {t('voice.listen.stop.cta')}
      </Button>

      <p className={styles.tip}>
        {t('voice.hear.tip')}{' '}
        <span lang={lang} className={styles.example}>
          “{language.example}”
        </span>
      </p>
    </section>
  )
}
