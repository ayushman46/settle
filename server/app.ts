/**
 * The Settle API: health, AI (`POST /api/scan`, `POST /api/describe`), exchange rates
 * (`GET /api/rates`) and Pro billing.
 *
 * Used twice: mounted inside the Vite dev server (see vite.config.ts) and wrapped with
 * static file serving for production (see web.ts / index.ts). No database, no sessions —
 * a photo or a sentence comes in, a draft goes out; a payment comes in, a signed license goes out.
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import {
  API_LIMITS,
  LICENSE_HEADER,
  TRANSCRIBE_LIMITS,
  type TranscribeResponse,
  type ApiErrorCode,
  type DescribeResponse,
  NOT_A_PAYMENT_CODE,
  NOT_A_HISTORY_CODE,
  type HealthResponse,
  type HistoryResponse,
  type ProofResponse,
  type ScanResponse,
} from '../shared/api'
import { registerBilling } from './billing'
import { registerSync, syncStoreFor, type SyncStore } from './sync'
import { registerCloud } from './cloud'
import { loadConfig, redactSecrets, type ServerConfig } from './config'
import { describeSplit, parseDescribeRequest } from './describe'
import { parseTranscribeRequest, transcribe } from './transcribe'
import { utcToday } from './describeText'
import { ERROR_MESSAGES, ERROR_STATUS, fail, NOT_JSON, ownPageOnly, readJson, type Logger, type Messages } from './http'
import { inspectImage } from './image'
import { MAX_TOKEN_LENGTH, verifyLicense } from './license'
import { extractBill, UpstreamError } from './nvidia'
import { isHistoryReply, NOT_A_HISTORY_MESSAGE, readHistory } from './history'
import { isProofReply, NOT_A_PAYMENT_MESSAGE, readProof } from './proof'
import { isAcceptableReply, isUsable, normalize, parseExtraction } from './parse'
import { createRatesSource, ratesCacheControl } from './rates'
import { clientKey, concurrencyLimit, createRateLimiter, tieredRateLimit, type LimitChoice } from './ratelimit'

export { loadConfig, ERROR_MESSAGES, ERROR_STATUS }
export type { ServerConfig, Logger }

/** Wording for `/api/describe`, where there's no photo and the fallback is filling the split in by hand. */
export const DESCRIBE_MESSAGES: Messages = {
  bad_request: 'Something went wrong sending that. Please try again.',
  not_configured: "AI isn't available right now — you can fill in the split yourself.",
  upstream_auth: "AI isn't working right now — you can fill in the split yourself.",
  rate_limited: 'Too many AI requests right now. Try again in a few minutes — or fill it in yourself.',
  timeout: 'That took too long. Please try again.',
  unreadable: "We couldn't work that one out. Try rephrasing — like 'Dinner 2400 with Riya and Sam'.",
}

const UPSTREAM_BUSY = 'The AI service is busy right now. Try again in a minute — or type the items in.'
const UPSTREAM_BUSY_DESCRIBE = 'The AI service is busy right now. Try again in a minute — or fill it in yourself.'
const SCANS_BUSY = 'Lots of bills are being read right now — try again in a moment.'
const DESCRIBES_BUSY = 'Lots of people are using AI right now — try again in a moment.'
const PROOFS_BUSY = 'The AI service is busy right now. Try again in a minute — or pick the person yourself.'
const PRO_DAILY_LIMIT = "You've reached today's fair-use limit for AI. It resets within a day — you can still fill things in yourself."
const INTERNAL_ERROR = 'Something went wrong on our side. Please try again.'

/** A slot frees up as soon as any request in flight finishes, usually within seconds. */
const BUSY_RETRY_AFTER_SECONDS = 10
/** After NVIDIA rejects the key, /api/health reports AI as off for this long. */
const KEY_REJECTED_MS = 10 * 60_000
const DAY_MS = 86_400_000
/** Wording for `/api/proof`: when a screenshot can't be read, the person picks who was paid. */
export const PROOF_MESSAGES: Messages = {
  bad_request: 'Something went wrong sending the screenshot. Please try again.',
  not_configured: "Screenshot reading isn't available right now — you can pick who was paid yourself.",
  upstream_auth: "Screenshot reading isn't working right now — you can pick who was paid yourself.",
  rate_limited: 'Too many screenshots right now. Try again in a few minutes — or pick the person yourself.',
  timeout: 'Reading the screenshot took too long. Try again, or pick the person yourself.',
  unreadable: "We couldn't read that screenshot. Try the full success screen, in good light.",
}

/** Wording for `/api/history` ("Who's paid?"): when screenshots can't be read, a statement or SMS still can. */
export const HISTORY_MESSAGES: Messages = {
  bad_request: 'Something went wrong sending the screenshot. Please try again.',
  not_configured: "Reading screenshots isn't available right now — your bank statement or SMS work on this phone.",
  upstream_auth: "Reading screenshots isn't working right now — your bank statement or SMS work on this phone.",
  rate_limited: 'Too many screenshots right now. Try again in a few minutes — or use your bank statement.',
  timeout: 'Reading the screenshot took too long. Try again, or use your bank statement.',
  unreadable: "We couldn't read that screenshot. Try your UPI app's history, filtered to money received.",
}

/** A sentence, a few names and a date: anything bigger isn't from our client. */
const MAX_DESCRIBE_BODY_BYTES = 16 * 1024

/** A recording of up to 78 s as base64, the names and a little room. */
const MAX_TRANSCRIBE_BODY_BYTES = Math.ceil((TRANSCRIBE_LIMITS.maxAudioBytes * 4) / 3) + 16 * 1024

export interface AppOptions {
  /** Defaults to `console`. */
  logger?: Logger
  /** Clock for the rate limiters, licenses and timings (tests). */
  now?: () => number
  /** How the server fetches the ECB's exchange rates (tests inject one). Defaults to `fetch`. */
  fetchImpl?: typeof fetch
  /** Where live groups' copies are kept (tests inject one). Defaults to what the settings ask for. */
  syncStore?: SyncStore | null
}

/** `GET /api/rates`: per client, a minute at a time. */
const RATES_LIMIT = { max: 60, windowMs: 60_000 }
const RATES_LIMITED = 'Too many rate lookups — try again in a minute, or enter the rate yourself.'

interface Route {
  /** Log prefix. */
  tag: '[scan]' | '[describe]' | '[transcribe]' | '[proof]' | '[history]'
  messages: Messages
  busy: string
}

const SCAN: Route = { tag: '[scan]', messages: {}, busy: UPSTREAM_BUSY }
const DESCRIBE: Route = { tag: '[describe]', messages: DESCRIBE_MESSAGES, busy: UPSTREAM_BUSY_DESCRIBE }
const TRANSCRIBE: Route = {
  tag: '[transcribe]',
  messages: {
    bad_request: "That recording didn't come through. Say it again, or type it.",
    unreadable: "We couldn't make out the words. Say it again, or type it.",
    timeout: 'Writing that down took too long. Say it again, or type it.',
  },
  busy: UPSTREAM_BUSY_DESCRIBE,
}
const PROOF: Route = { tag: '[proof]', messages: PROOF_MESSAGES, busy: PROOFS_BUSY }
const HISTORY: Route = { tag: '[history]', messages: HISTORY_MESSAGES, busy: PROOFS_BUSY }

const HistoryRequestSchema = z.object({ image: z.string().min(1), today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })

/** `fail` with the route's own wording for `code`, when it has one. */
function failOn(c: Context, route: Route, code: ApiErrorCode, status?: ContentfulStatusCode) {
  return fail(c, code, { message: route.messages[code], ...(status === undefined ? {} : { status }) })
}

const ScanRequestSchema = z.object({ image: z.string().min(1) })

export function createApp(config: ServerConfig, options: AppOptions = {}): Hono {
  const log = options.logger ?? console
  const now = options.now ?? Date.now
  const redact = (text: string) => redactSecrets(text, config.apiKey, config.billing.razorpay?.keySecret, config.proxySecret)
  const app = new Hono()
  const syncStore = options.syncStore === undefined ? syncStoreFor(config, options.fetchImpl) : options.syncStore

  /** When NVIDIA last rejected the key; /api/health reports AI as off for a while after (until a call works again). */
  let keyRejectedAt: number | null = null
  const aiAvailable = () => config.apiKey !== null && (keyRejectedAt === null || now() - keyRejectedAt >= KEY_REJECTED_MS)

  // API answers are per-request and may describe someone's bill: never cache them. Exchange
  // rates are public and the same for everyone: their own successful answers say how long to keep them.
  app.use('/api/*', async (c, next) => {
    await next()
    if (c.req.path === '/api/rates' && c.res.status === 200 && c.res.headers.has('Cache-Control')) return
    c.header('Cache-Control', 'no-store')
  })

  app.get('/api/health', (c) => {
    const body: HealthResponse = { ok: true, configured: aiAvailable(), models: config.models, sync: syncStore !== null }
    return c.json(body)
  })

  const guard = ownPageOnly({ trustProxy: config.trustProxy, proxySecret: config.proxySecret, log })

  /* ---------------------------------------------------------------- AI allowances */

  // Free: per client IP (scans and describes together). Pro: per license, per day.
  const ipLimiter = config.rateLimit.max > 0 ? createRateLimiter(config.rateLimit, now) : null
  const proLimiter = config.proAiPerDay > 0 ? createRateLimiter({ max: config.proAiPerDay, windowMs: DAY_MS }, now) : null

  /** The license id behind a valid, active `X-Settle-License` header, else null. */
  function proLicenseId(c: Context): string | null {
    const token = c.req.header(LICENSE_HEADER)?.trim()
    if (!token || token.length > MAX_TOKEN_LENGTH || config.license.publicKey === null) return null
    const check = verifyLicense(token, config.license.publicKey, Math.floor(now() / 1000))
    return check.active ? check.license.id : null
  }

  const aiAllowance = (route: Route): MiddlewareHandler =>
    tieredRateLimit<'free' | 'pro'>({
      now,
      choose: (c): LimitChoice<'free' | 'pro'> | null => {
        const licenseId = proLicenseId(c)
        if (licenseId !== null) return proLimiter && { limiter: proLimiter, key: `license:${licenseId}`, tier: 'pro' }
        return ipLimiter && { limiter: ipLimiter, key: clientKey(c, config), tier: 'free' }
      },
      onLimited: (c, _retryAfter, tier) => fail(c, 'rate_limited', { message: tier === 'pro' ? PRO_DAILY_LIMIT : route.messages.rate_limited }),
    })

  const inFlight = (busyMessage: string) =>
    concurrencyLimit(config.maxConcurrentScans, (c) => {
      c.header('Retry-After', String(BUSY_RETRY_AFTER_SECONDS))
      return fail(c, 'rate_limited', { message: busyMessage })
    })

  /* ---------------------------------------------------------------- POST /api/scan */

  app.post(
    '/api/scan',
    guard,
    aiAllowance(SCAN),
    inFlight(SCANS_BUSY),
    bodyLimit({ maxSize: API_LIMITS.maxBodyBytes, onError: (c) => fail(c, 'image_too_large') }),
    async (c) => {
      const json = await readJson(c)
      const request = json === NOT_JSON ? null : ScanRequestSchema.safeParse(json)
      if (!request?.success) return fail(c, 'bad_request')

      const photo = inspectImage(request.data.image)
      if (!photo.ok) return fail(c, photo.code)
      if (config.apiKey === null) return fail(c, 'not_configured')

      const started = now()
      try {
        const result = await extractBill(config, photo.dataUrl, {
          signal: c.req.raw.signal,
          accept: isAcceptableReply,
          onAttemptFailed: (error) => log.warn(`[scan] attempt failed: ${describeUpstream(error, redact)}`),
        })
        keyRejectedAt = null
        const extraction = parseExtraction(result.raw)
        const elapsed = now() - started
        if (!extraction.isBill) {
          log.info(`[scan] not a bill · ${result.model} · ${elapsed} ms`)
          return fail(c, 'not_a_bill')
        }
        const scan: ScanResponse = normalize(extraction, result.model)
        if (!isUsable(scan)) {
          log.info(`[scan] nothing usable · ${result.model} · ${elapsed} ms`)
          return fail(c, 'unreadable')
        }
        const what = scan.items.length > 0 ? `${scan.items.length} items` : 'total only'
        log.info(`[scan] ok · ${result.model} · ${what} · ${scan.category ?? 'no category'} · ${Math.round(photo.bytes / 1024)} KB · ${elapsed} ms`)
        return c.json(scan)
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error
        return upstreamFailure(c, error, SCAN)
      }
    },
  )

  /* ---------------------------------------------------------------- POST /api/describe */

  app.post(
    '/api/describe',
    guard,
    aiAllowance(DESCRIBE),
    inFlight(DESCRIBES_BUSY),
    bodyLimit({ maxSize: MAX_DESCRIBE_BODY_BYTES, onError: (c) => failOn(c, DESCRIBE, 'bad_request', 413) }),
    async (c) => {
      const json = await readJson(c)
      const request = json === NOT_JSON ? null : parseDescribeRequest(json, utcToday(now()))
      if (request === null) return failOn(c, DESCRIBE, 'bad_request')
      if (!request.ok) return fail(c, 'bad_request', { message: request.message })
      if (config.apiKey === null) return failOn(c, DESCRIBE, 'not_configured')

      const started = now()
      try {
        const { outcome, model } = await describeSplit(config, request.input, {
          signal: c.req.raw.signal,
          onAttemptFailed: (error) => log.warn(`[describe] attempt failed: ${describeUpstream(error, redact)}`),
        })
        keyRejectedAt = null
        const elapsed = now() - started
        if (outcome.kind === 'not_a_split') {
          log.info(`[describe] not a split · ${model} · ${elapsed} ms`)
          return fail(c, 'not_a_split')
        }
        const { split } = outcome
        log.info(`[describe] ok · ${model} · ${split.mode} · ${split.people.length} people · ${elapsed} ms`)
        const body: DescribeResponse = { ...split, model }
        return c.json(body)
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error
        return upstreamFailure(c, error, DESCRIBE)
      }
    },
  )

  /* ---------------------------------------------------------------- POST /api/transcribe */

  // Speaking is free and unlimited for people; this cap only stops a script from draining the key.
  // (One split is a few recordings: the words so far are written down at each pause.)
  const voiceLimiter = createRateLimiter({ max: 120, windowMs: 600_000 }, now)

  app.post(
    '/api/transcribe',
    guard,
    tieredRateLimit<'voice'>({
      now,
      choose: (c) => ({ limiter: voiceLimiter, key: proLicenseId(c) ?? clientKey(c, config), tier: 'voice' }),
      onLimited: (c) => fail(c, 'rate_limited', { message: UPSTREAM_BUSY_DESCRIBE }),
    }),
    inFlight(DESCRIBES_BUSY),
    bodyLimit({ maxSize: MAX_TRANSCRIBE_BODY_BYTES, onError: (c) => failOn(c, TRANSCRIBE, 'bad_request', 413) }),
    async (c) => {
      const json = await readJson(c)
      const request = json === NOT_JSON ? null : parseTranscribeRequest(json)
      if (request === null || !request.ok) return failOn(c, TRANSCRIBE, 'bad_request')
      if (config.apiKey === null) return failOn(c, TRANSCRIBE, 'not_configured')

      const started = now()
      try {
        const { text, model } = await transcribe(config, request.input, {
          signal: c.req.raw.signal,
          onAttemptFailed: (error) => log.warn(`[transcribe] attempt failed: ${describeUpstream(error, redact)}`),
        })
        keyRejectedAt = null
        // Never the words themselves: only how much was said, and how long it took.
        log.info(`[transcribe] ok · ${model} · ${request.input.seconds.toFixed(1)} s · ${text.split(' ').length} words · ${now() - started} ms`)
        const body: TranscribeResponse = { text, model }
        return c.json(body)
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error
        return upstreamFailure(c, error, TRANSCRIBE)
      }
    },
  )

  function upstreamFailure(c: Context, error: UpstreamError, route: Route) {
    const summary = describeUpstream(error, redact)
    switch (error.kind) {
      case 'aborted':
        log.info(`${route.tag} cancelled by the client`)
        return failOn(c, route, 'timeout', 408)
      case 'not_configured':
        return failOn(c, route, 'not_configured')
      case 'auth':
        keyRejectedAt = now()
        log.error(`${route.tag} ${summary} — check NVIDIA_API_KEY. AI shows as off for the next ${KEY_REJECTED_MS / 60_000} minutes.`)
        return failOn(c, route, 'upstream_auth')
      case 'rate_limited':
        log.warn(`${route.tag} ${summary}`)
        if (error.retryAfter !== null) c.header('Retry-After', String(Math.max(1, error.retryAfter)))
        return fail(c, 'rate_limited', { message: route.busy })
      case 'timeout':
        log.error(`${route.tag} ${summary}`)
        return failOn(c, route, 'timeout')
      case 'bad_output':
        log.error(`${route.tag} ${summary}`)
        return failOn(c, route, 'unreadable')
      case 'unavailable':
        log.error(`${route.tag} ${summary}${error.status === 404 ? ' — check the model ids in NVIDIA_MODEL / NVIDIA_TEXT_MODEL' : ''}`)
        return failOn(c, route, 'upstream_error')
    }
  }

  /* ---------------------------------------------------------------- POST /api/proof */

  app.post(
    '/api/proof',
    guard,
    aiAllowance(PROOF),
    inFlight(PROOFS_BUSY),
    bodyLimit({ maxSize: API_LIMITS.maxBodyBytes, onError: (c) => fail(c, 'image_too_large') }),
    async (c) => {
      const json = await readJson(c)
      const request = json === NOT_JSON ? null : ScanRequestSchema.safeParse(json)
      if (!request?.success) return fail(c, 'bad_request')

      const photo = inspectImage(request.data.image)
      if (!photo.ok) return fail(c, photo.code)
      if (config.apiKey === null) return failOn(c, PROOF, 'not_configured')

      const started = now()
      try {
        const { outcome, model } = await readProof(config, photo.dataUrl, {
          signal: c.req.raw.signal,
          accept: isProofReply,
          onAttemptFailed: (error) => log.warn(`[proof] attempt failed: ${describeUpstream(error, redact)}`),
        })
        keyRejectedAt = null
        const elapsed = now() - started
        if (outcome.kind === 'not_a_payment') {
          log.info(`[proof] not a payment · ${model} · ${elapsed} ms`)
          return c.json({ error: { code: NOT_A_PAYMENT_CODE, message: NOT_A_PAYMENT_MESSAGE } }, 422)
        }
        // Amounts, names and references are never logged: only what kind of reading it was.
        log.info(`[proof] ok · ${model} · ${outcome.proof.status} · ${Math.round(photo.bytes / 1024)} KB · ${elapsed} ms`)
        const body: ProofResponse = { ...outcome.proof, model }
        return c.json(body)
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error
        return upstreamFailure(c, error, PROOF)
      }
    },
  )

  /* ---------------------------------------------------------------- POST /api/history */

  app.post(
    '/api/history',
    guard,
    aiAllowance(HISTORY),
    inFlight(PROOFS_BUSY),
    bodyLimit({ maxSize: API_LIMITS.maxBodyBytes, onError: (c) => fail(c, 'image_too_large') }),
    async (c) => {
      const json = await readJson(c)
      const request = json === NOT_JSON ? null : HistoryRequestSchema.safeParse(json)
      if (!request?.success) return fail(c, 'bad_request')

      const photo = inspectImage(request.data.image)
      if (!photo.ok) return fail(c, photo.code)
      if (config.apiKey === null) return failOn(c, HISTORY, 'not_configured')

      // The client's own day (India runs ahead of UTC): never more than a day off the server's.
      const serverToday = utcToday(now())
      const asked = request.data.today
      const today = asked && Math.abs(Date.parse(asked) - Date.parse(serverToday)) <= 86_400_000 ? asked : serverToday
      const started = now()
      try {
        const { outcome, model } = await readHistory(config, photo.dataUrl, today, {
          signal: c.req.raw.signal,
          accept: isHistoryReply,
          onAttemptFailed: (error) => log.warn(`[history] attempt failed: ${describeUpstream(error, redact)}`),
        })
        keyRejectedAt = null
        const elapsed = now() - started
        if (outcome.kind === 'not_a_history') {
          log.info(`[history] not a history · ${model} · ${elapsed} ms`)
          return c.json({ error: { code: NOT_A_HISTORY_CODE, message: NOT_A_HISTORY_MESSAGE } }, 422)
        }
        // Names, amounts and references are never logged: only how many rows there were.
        log.info(`[history] ok · ${model} · ${outcome.rows.length} received · ${outcome.skippedOutgoing} sent · ${elapsed} ms`)
        const body: HistoryResponse = { app: outcome.app, rows: outcome.rows, skippedOutgoing: outcome.skippedOutgoing, model }
        return c.json(body)
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error
        return upstreamFailure(c, error, HISTORY)
      }
    },
  )

  /* ---------------------------------------------------------------- GET /api/rates */

  const rates = createRatesSource({ fetchImpl: options.fetchImpl, now, log })
  const ratesLimiter = createRateLimiter(RATES_LIMIT, now)

  app.get('/api/rates', async (c) => {
    const decision = ratesLimiter.hit(clientKey(c, config))
    if (!decision.allowed) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((decision.resetAt - now()) / 1000))))
      return fail(c, 'rate_limited', { message: RATES_LIMITED })
    }
    const asked = c.req.query('date')?.trim()
    const result = await rates.lookup(asked ? asked : null)
    if (!result.ok) {
      return result.code === 'bad_request' ? fail(c, 'bad_request', { message: 'Ask for a date as YYYY-MM-DD.' }) : fail(c, 'rates_unavailable')
    }
    c.header('Cache-Control', ratesCacheControl(result.newest))
    return c.json(result.body)
  })

  /* ---------------------------------------------------------------- billing, licenses */

  registerBilling(app, { config, log, now, ownPageOnly: guard })

  /* ---------------------------------------------------------------- live groups */

  registerSync(app, { config, log, now, ownPageOnly: guard, store: syncStore })

  /* ---------------------------------------------------------------- Settle accounts */

  registerCloud(app, { url: config.cloudUrl, trust: { trustProxy: config.trustProxy, proxySecret: config.proxySecret }, log, fetchImpl: options.fetchImpl })

  /* ---------------------------------------------------------------- everything else */

  for (const path of ['/api/scan', '/api/describe', '/api/proof']) {
    app.on(['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], path, (c) => {
      c.header('Allow', 'POST')
      return fail(c, 'bad_request', { status: 405, message: 'Use POST here.' })
    })
  }
  app.on(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], '/api/rates', (c) => {
    c.header('Allow', 'GET, HEAD')
    return fail(c, 'bad_request', { status: 405, message: 'Use GET for exchange rates.' })
  })
  app.on(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], '/api/health', (c) => {
    c.header('Allow', 'GET, HEAD')
    return fail(c, 'bad_request', { status: 405, message: 'Use GET for the health check.' })
  })
  app.all('/api/*', (c) => fail(c, 'bad_request', { status: 404, message: "That API endpoint doesn't exist." }))
  app.notFound((c) => fail(c, 'bad_request', { status: 404, message: 'Not found.' }))

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      if (error.status === 413) return fail(c, 'image_too_large')
      return fail(c, 'bad_request', { status: error.status >= 400 && error.status < 500 ? error.status : 400 })
    }
    const detail = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error)
    log.error(`[api] ${c.req.method} ${c.req.path} failed: ${redact(detail)}`)
    return fail(c, 'upstream_error', { status: 500, message: INTERNAL_ERROR })
  })

  return app
}

function describeUpstream(error: UpstreamError, redact: (text: string) => string): string {
  const parts = [error.message]
  // A reply that isn't the JSON we asked for can echo someone's bill or sentence: never log it.
  // NVIDIA's own error messages (HTTP failures) are kept for the operator.
  if (error.kind === 'bad_output') {
    if (error.detail) parts.push('the reply itself is not logged (it may quote the user)')
  } else if (error.detail) {
    parts.push(`upstream said: ${error.detail.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  return redact(parts.join(' · '))
}
