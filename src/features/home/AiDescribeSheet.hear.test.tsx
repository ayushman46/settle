/**
 * "Speak to split" by recording alone (phones, and browsers without speech recognition), inside a
 * group: the recording is written down by `POST /api/transcribe` — told the group's members —
 * at each pause, the words decide when listening ends, and the split is then checked in two steps.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addFriend, createGroup, expensesStore, updateProfile } from '../../data'
import { ME_ID } from '../../domain/types'
import type * as Recorder from '../../lib/recorder'
import type { MicRecording } from '../../lib/recorder'
import { json, renderAt, route } from '../pro/testing'
import { AiDescribeSheet } from './AiDescribeSheet'
import { atTime, described, resetHome, serveDescribe, serveHealth, testSigner } from './testKit'

vi.mock('./voice.enabled', () => ({ VOICE_ENABLED: true }))

/** A recording the test drives: how long someone has spoken, and how long it's been quiet since. */
const mic = vi.hoisted(() => ({
  spoken: 0,
  quiet: 0,
  seconds: 0,
  finished: 0,
  cancelled: 0,
  refuse: null as null | string,
  onBlock: null as null | ((rec: unknown) => void),
  rec: null as unknown,
}))

vi.mock('../../lib/recorder', async (original) => {
  const real = await original<typeof Recorder>()
  return {
    ...real,
    canRecord: () => true,
    oneMicAtATime: () => true,
    startRecording: async (onBlock?: (rec: MicRecording) => void): Promise<MicRecording> => {
      if (mic.refuse) throw Object.assign(new Error('refused'), { name: mic.refuse })
      const wav = () => (mic.spoken >= 250 ? real.encodeWav(new Float32Array(1600), real.RECORD_RATE) : null)
      const rec: MicRecording = {
        finish: () => {
          mic.finished++
          return wav()
        },
        peek: wav,
        cancel: () => {
          mic.cancelled++
        },
        level: () => 0.2,
        seconds: () => mic.seconds,
        spokenMs: () => mic.spoken,
        quietMs: () => mic.quiet,
        heardAnything: () => true,
      }
      mic.onBlock = onBlock as (rec: unknown) => void
      mic.rec = rec
      return rec
    },
  }
})

const SLOW = { timeout: 20_000 }
let nikhil: string
let pooja: string
let groupId: string

beforeEach(async () => {
  resetHome()
  Object.assign(mic, { spoken: 0, quiet: 0, seconds: 0, finished: 0, cancelled: 0, refuse: null, onBlock: null, rec: null })
  atTime(new Date(2026, 11, 2, 12))
  await testSigner()
  serveHealth()
  updateProfile({ name: 'Ayush', currency: 'INR', onboarded: true })
  nikhil = addFriend({ name: 'Nikhil Rao' }).id
  pooja = addFriend({ name: 'Pooja' }).id
  addFriend({ name: 'Priyanka' })
  groupId = createGroup({ name: 'Flat 4B', emoji: '🏠', kind: 'home', currency: 'INR', memberIds: [ME_ID, nikhil, pooja] }).id
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetHome()
})

/** Answers `POST /api/transcribe` with each reply in turn (the last one repeats), and records the requests. */
function serveTranscribe(...replies: Array<string | { status: number; code: string }>) {
  const calls: Array<{ people?: string[]; lang?: string; audio: string }> = []
  route('/api/transcribe', (init) => {
    calls.push(JSON.parse(String(init?.body ?? 'null')))
    const reply = replies[Math.min(calls.length, replies.length) - 1] ?? ''
    return typeof reply === 'string' ? json({ text: reply, model: 'nvidia/test-audio' }) : json({ error: { code: reply.code, message: 'no' } }, reply.status)
  })
  return calls
}

async function listenInGroup() {
  const view = renderAt(`/app/groups/${groupId}`, <AiDescribeSheet open onClose={() => undefined} startWith="voice" groupId={groupId} />)
  const sheet = await screen.findByRole('dialog', { name: 'Just say it' })
  const panel = await within(sheet).findByRole('region', { name: 'Listening in English' })
  await waitFor(() => expect(mic.onBlock).not.toBeNull())
  return { ...view, sheet, panel }
}

/** The recorder reports a block: this much speech so far, quiet for this long since. */
function hear(spoken: number, quiet: number): void {
  Object.assign(mic, { spoken, quiet, seconds: (spoken + quiet) / 1000 })
  act(() => mic.onBlock?.(mic.rec))
}

describe('AiDescribeSheet — heard by recording, in a group', SLOW, () => {
  it('writes the recording down at a pause (told the group’s members), ends once it reads as a whole split, then checks it in two steps', async () => {
    const transcribed = serveTranscribe('Dinner 2400 with Nickel and Pooja, I paid')
    const describes = serveDescribe(described({ payer: 'Me', people: [{ name: 'Me', value: null }, { name: 'Nickel', value: null }, { name: 'Pooja', value: null }] }))
    const { sheet, panel, user } = await listenInGroup()

    // Still talking: nothing is sent.
    hear(1500, 300)
    expect(transcribed).toHaveLength(0)
    // A pause: the recording so far is written down, with only the group's members as the names to listen for.
    hear(3000, 1300)
    await waitFor(() => expect(transcribed).toHaveLength(1))
    expect(transcribed[0]).toMatchObject({ people: ['Nikhil Rao', 'Pooja'], lang: 'en-IN' })
    expect(transcribed[0]?.audio.length).toBeGreaterThan(100)
    // The words so far show while listening.
    expect(await within(panel).findByText(/Dinner 2400 with Nickel and Pooja/)).toBeInTheDocument()

    // It reads as a whole split, so two seconds of quiet is enough — and it isn't transcribed a second time.
    hear(3000, 2100)
    await within(sheet).findByRole('heading', { name: 'Who’s in this split' })
    expect(transcribed).toHaveLength(1)
    expect(describes[0]?.body).toMatchObject({ text: 'Dinner 2400 with Nickel and Pooja, I paid', source: 'voice', lang: 'en-IN', people: ['Nikhil Rao', 'Pooja'] })

    expect(within(sheet).getByText('“Dinner 2400 with Nickel and Pooja, I paid”')).toBeInTheDocument()
    expect(within(sheet).getByRole('combobox', { name: /Heard “Nickel”/ })).toHaveValue(nikhil)
    await user.click(within(sheet).getByRole('button', { name: 'Next: who paid' }))
    expect(within(sheet).getByRole('radio', { name: 'You' })).toBeChecked()
    await user.click(within(sheet).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(expensesStore.get()).toHaveLength(1))
    expect(expensesStore.get()[0]).toMatchObject({ groupId, payerId: ME_ID, total: 240000, source: 'voice' })
    expect(expensesStore.get()[0]?.participants.map((p) => p.friendId).sort()).toEqual([ME_ID, nikhil, pooja].sort())
  })

  it('keeps listening through a thinking pause while the split is unfinished', async () => {
    const transcribed = serveTranscribe('Dinner at Toit was 2400', 'Dinner at Toit was 2400, split with Nikhil and Pooja')
    serveDescribe(described({ people: [{ name: 'Me', value: null }, { name: 'Nikhil Rao', value: null }, { name: 'Pooja', value: null }] }))
    const { sheet, panel } = await listenInGroup()

    hear(2000, 1300)
    await within(panel).findByText(/Dinner at Toit was 2400/)
    // No people yet: two (even three) seconds of quiet doesn't end it.
    hear(2000, 3000)
    expect(within(sheet).getByRole('region', { name: 'Listening in English' })).toBeInTheDocument()
    expect(mic.finished).toBe(0)

    // They carry on; at the next pause the whole of it is written down again.
    hear(4500, 200)
    hear(4500, 1300)
    await waitFor(() => expect(transcribed).toHaveLength(2))
    await within(panel).findByText(/split with Nikhil and Pooja/)
    hear(4500, 2100)
    await within(sheet).findByRole('heading', { name: 'Who’s in this split' })
    expect(within(sheet).getByText('“Dinner at Toit was 2400, split with Nikhil and Pooja”')).toBeInTheDocument()
  })

  it('Stop sends what was said so far to be written down', async () => {
    const transcribed = serveTranscribe('Cab 600 with Pooja')
    serveDescribe(described({ title: 'Cab', amount: 600, people: [{ name: 'Me', value: null }, { name: 'Pooja', value: null }] }))
    const { sheet, user } = await listenInGroup()
    hear(1800, 200)
    await user.click(within(sheet).getByRole('button', { name: 'Stop' }))
    await within(sheet).findByRole('heading', { name: 'Who’s in this split' })
    expect(transcribed).toHaveLength(1)
    // Written down and read: the "writing it down" line is gone, and the words are shown.
    expect(within(sheet).queryByText('Writing down what you said…')).not.toBeInTheDocument()
    expect(within(sheet).getByText('“Cab 600 with Pooja”')).toBeInTheDocument()
  })

  it.each([
    [{ status: 422, code: 'unreadable' }, "Didn't catch that"],
    [{ status: 429, code: 'rate_limited' }, "Voice didn't work this time"],
  ])('says what went wrong when the recording can’t be written down (%j)', async (reply, title) => {
    serveTranscribe(reply)
    const describes = serveDescribe(described())
    const { sheet, user } = await listenInGroup()
    hear(1800, 200)
    await user.click(within(sheet).getByRole('button', { name: 'Stop' }))
    expect(await within(sheet).findByText(title)).toBeInTheDocument()
    expect(describes).toHaveLength(0)
    expect(expensesStore.get()).toHaveLength(0)
  })

  it('says so when nothing was said', async () => {
    const transcribed = serveTranscribe('x')
    const { sheet } = await listenInGroup()
    hear(0, 9500)
    expect(await within(sheet).findByText("Didn't catch that")).toBeInTheDocument()
    expect(transcribed).toHaveLength(0)
  })

  it('asks for the microphone when it is blocked', async () => {
    mic.refuse = 'NotAllowedError'
    renderAt(`/app/groups/${groupId}`, <AiDescribeSheet open onClose={() => undefined} startWith="voice" groupId={groupId} />)
    const sheet = await screen.findByRole('dialog', { name: 'Just say it' })
    expect(await within(sheet).findByText(/Allow the microphone for Settle/)).toBeInTheDocument()
  })
})

describe('AiDescribeSheet — a recorder that gives no sound', { timeout: 20_000 }, () => {
  it('says voice did not work when there is no other way to listen', async () => {
    serveTranscribe('x')
    const { sheet } = await listenInGroup()
    // The recording started, but not one block of sound arrives.
    expect(await within(sheet).findByText("Voice didn't work this time", {}, { timeout: 5000 })).toBeInTheDocument()
    expect(mic.cancelled).toBeGreaterThan(0)
  })

  it('falls back to the browser’s own speech recognition when it has one', async () => {
    const started: string[] = []
    class FakeRecognition {
      lang = ''
      continuous = false
      interimResults = false
      maxAlternatives = 1
      onresult = null
      onerror = null
      onend: (() => void) | null = null
      start(): void {
        started.push(this.lang)
      }
      stop(): void {
        this.onend?.()
      }
      abort(): void {
        this.onend?.()
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition)
    serveTranscribe('x')
    const { sheet } = await listenInGroup()
    await waitFor(() => expect(started).toEqual(['en-IN']), { timeout: 5000 })
    // Still listening — by the browser now, with the recorder let go (the microphone goes to one listener at a time).
    expect(within(sheet).getByRole('region', { name: 'Listening in English' })).toBeInTheDocument()
    expect(mic.cancelled).toBeGreaterThan(0)
  })
})
