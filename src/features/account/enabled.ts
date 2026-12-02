/**
 * Settle accounts (passkey sign-in, and the sync of everything to the account) — paused.
 *
 * While this is false the app asks nobody to sign in and runs from the phone alone: no passkey
 * prompt, no sign-in wall, and not one request to the account service (`cloud()` in ./api answers
 * without touching the network). Nothing is deleted anywhere: accounts, their passkeys and their
 * data stay in the database exactly as they were, still locked to their owners; this phone's own
 * data is never wiped (sign-out and account deletion can't be reached); and the sync's bookmark
 * ('settle-cloud-sync') is kept, so turning this back to true carries on where each phone left off.
 */
export const ACCOUNTS_ENABLED = false
