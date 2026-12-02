/**
 * Accounts are paused (src/features/account/enabled.ts): nobody is asked to sign in, even on a
 * phone that can make a passkey (the case the sign-in gate used to act on), and the app never
 * talks to the account service.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateProfile } from '../data'
import { ACCOUNTS_ENABLED } from '../features/account/enabled'
import { fetchMock, testSigner } from '../features/pro/testing'
import { currentUrl, renderApp, resetShell, serveHealth } from './testKit'

const SLOW = { timeout: 20_000 }

/** A browser with passkeys, on a phone that can make one. */
class PasskeyCapable {
  static isUserVerifyingPlatformAuthenticatorAvailable(): Promise<boolean> {
    return Promise.resolve(true)
  }
}

function cloudRequests(): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url instanceof Request ? url.url : url)).filter((url) => url.includes('/api/cloud'))
}

/** Lets effects, timers and lazy screens run, so a request that was going to happen has happened. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300))
}

beforeEach(async () => {
  resetShell()
  await testSigner()
  serveHealth()
  vi.stubGlobal('PublicKeyCredential', PasskeyCapable)
  updateProfile({ name: 'Ayush', currency: 'INR', onboarded: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetShell()
})

describe('Accounts paused — no sign-in anywhere', SLOW, () => {
  it('is what this build ships with', () => {
    expect(ACCOUNTS_ENABLED).toBe(false)
    expect(typeof window.PublicKeyCredential).toBe('function')
  })

  it('opens Home straight away, with no passkey prompt and no account request', async () => {
    renderApp('/app')
    expect(await screen.findByRole('heading', { level: 1, name: 'Hi, Ayush' })).toBeInTheDocument()
    await settle()
    expect(currentUrl()).toBe('/app')
    expect(screen.queryByText(/Create passkey/)).toBeNull()
    expect(cloudRequests()).toEqual([])
  })

  it('opens Groups straight away, with no passkey prompt and no account request', async () => {
    renderApp('/app/groups')
    await waitFor(() => expect(document.title).toMatch(/^Groups/))
    await settle()
    expect(currentUrl()).toBe('/app/groups')
    expect(screen.queryByText(/Create passkey/)).toBeNull()
    expect(cloudRequests()).toEqual([])
  })

  it('shows the paused page at /app/account, without asking the account service anything', async () => {
    renderApp('/app/account')
    expect(await screen.findByText('No sign-in needed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back up my data' })).toBeInTheDocument()
    await settle()
    expect(currentUrl()).toBe('/app/account')
    expect(screen.queryByText(/Create passkey/)).toBeNull()
    expect(cloudRequests()).toEqual([])
  })

  it('has no Settle account row on the You tab', async () => {
    renderApp('/app/you')
    await waitFor(() => expect(document.title).toMatch(/^You/))
    await settle()
    expect(screen.queryByText('Settle account')).toBeNull()
    expect(screen.queryByText(/Sign in with your fingerprint or face/)).toBeNull()
    expect(cloudRequests()).toEqual([])
  })
})
