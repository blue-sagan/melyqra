// "Test Daraja connection": a no-money diagnostic for the dashboard.
//
// It answers the questions a merchant actually has when payments fail —
// "are the platform credentials right?", "is the gateway switched on?",
// "can Melyqra read my passkey?" — without sending an STK Push.
//
// Every result is a short machine code; the dashboard turns codes into words
// (see daraja-explain.mjs). Nothing here ever returns a credential, token,
// callback URL, passkey, or raw provider response body.

import { DarajaCallError, createDarajaAdapter, decryptDestinationPasskey } from './daraja-adapter.mjs'

const CALLBACK_PATH_RE = /\/functions\/v1\/daraja-callback(?:\/|$)/

/**
 * Validates the platform configuration without calling Safaricom.
 * @param {Record<string, string | undefined>} env
 * @param {{ activeKeyId?: string, keys?: Record<string, string> }} keyring
 */
export function inspectDarajaConfig(env, keyring) {
  const environment = env.DARAJA_ENVIRONMENT ?? 'sandbox'
  const problems = []
  if (environment !== 'sandbox' && environment !== 'production') problems.push('DARAJA_CONFIG_ENVIRONMENT')
  if (environment === 'production' && env.DARAJA_PRODUCTION_ENABLED !== 'true') problems.push('DARAJA_CONFIG_PRODUCTION_DISABLED')
  if (!env.DARAJA_CONSUMER_KEY?.trim()) problems.push('DARAJA_CONFIG_MISSING_CONSUMER_KEY')
  if (!env.DARAJA_CONSUMER_SECRET?.trim()) problems.push('DARAJA_CONFIG_MISSING_CONSUMER_SECRET')
  const callback = env.DARAJA_CALLBACK_URL?.trim() ?? ''
  if (!callback) problems.push('DARAJA_CONFIG_MISSING_CALLBACK')
  else {
    try {
      const url = new URL(callback)
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || !CALLBACK_PATH_RE.test(url.pathname)) problems.push('DARAJA_CONFIG_BAD_CALLBACK')
    } catch {
      problems.push('DARAJA_CONFIG_BAD_CALLBACK')
    }
  }
  const keyId = keyring?.activeKeyId
  if (typeof keyId !== 'string' || typeof keyring?.keys?.[keyId] !== 'string') problems.push('DARAJA_CONFIG_KEYRING')
  const workerFlag = env.DARAJA_STK_WORKER_ENABLED
  const workerEnabled = workerFlag === 'true' || (workerFlag == null && environment === 'sandbox')
  return { environment, problems, workerEnabled }
}

function check(id, ok, extra = {}) {
  return { id, ok, ...extra }
}

/**
 * Runs the full diagnostic.
 * @param {{
 *   env: Record<string, string | undefined>,
 *   keyring: { activeKeyId?: string, keys?: Record<string, string> },
 *   destinations: { id: string, type: string, shortcode: string, status: string, passkey_encrypted: string | null }[],
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 * }} input
 */
export async function runDarajaCheck({ env, keyring, destinations, fetchImpl = fetch, now = () => Date.now() }) {
  const { environment, problems, workerEnabled } = inspectDarajaConfig(env, keyring)
  const checks = []

  checks.push(check('config', problems.length === 0, problems.length ? { code: problems[0], codes: problems } : {}))
  checks.push(check('worker', workerEnabled, workerEnabled ? {} : { code: 'DARAJA_WORKER_DISABLED' }))

  // OAuth: the single call that proves the consumer key + secret are right.
  const credentialsPresent = !problems.some((code) => code === 'DARAJA_CONFIG_MISSING_CONSUMER_KEY' || code === 'DARAJA_CONFIG_MISSING_CONSUMER_SECRET' || code === 'DARAJA_CONFIG_ENVIRONMENT' || code === 'DARAJA_CONFIG_PRODUCTION_DISABLED')
  if (!credentialsPresent) {
    checks.push(check('oauth', false, { code: 'DARAJA_CONFIG_MISSING_CREDENTIALS', skipped: true }))
  } else {
    const started = now()
    try {
      const adapter = createDarajaAdapter({
        environment,
        productionEnabled: env.DARAJA_PRODUCTION_ENABLED === 'true',
        consumerKey: env.DARAJA_CONSUMER_KEY ?? '',
        consumerSecret: env.DARAJA_CONSUMER_SECRET ?? '',
        // The token call never uses these, but the adapter validates them up
        // front; stand-ins keep a bad callback or keyring from masking the
        // credential result (they are reported by the config check instead).
        callbackUrl: problems.includes('DARAJA_CONFIG_MISSING_CALLBACK') || problems.includes('DARAJA_CONFIG_BAD_CALLBACK') ? 'https://invalid.example/functions/v1/daraja-callback' : env.DARAJA_CALLBACK_URL ?? '',
        destinationKeyring: problems.includes('DARAJA_CONFIG_KEYRING') ? { activeKeyId: 'check', keys: { check: 'A'.repeat(43) } } : keyring,
      }, { fetchImpl })
      await adapter.checkCredentials()
      checks.push(check('oauth', true, { latency_ms: Math.max(0, Math.round(now() - started)) }))
    } catch (error) {
      const code = error instanceof DarajaCallError ? error.code : 'DARAJA_CHECK_FAILED'
      checks.push(check('oauth', false, { code, latency_ms: Math.max(0, Math.round(now() - started)) }))
    }
  }

  // Each destination: can the stored passkey be decrypted with today's keys?
  const active = destinations.filter((destination) => destination.status === 'active')
  if (active.length === 0) {
    checks.push(check('destinations', false, { code: 'DARAJA_NO_ACTIVE_DESTINATION' }))
  }
  for (const destination of active) {
    const base = { destination_id: destination.id, type: destination.type, shortcode: destination.shortcode }
    if (!destination.passkey_encrypted) {
      checks.push(check('destination', false, { ...base, code: 'DARAJA_DESTINATION_NO_PASSKEY' }))
      continue
    }
    try {
      await decryptDestinationPasskey(destination.passkey_encrypted, destination.id, keyring)
      checks.push(check('destination', true, base))
    } catch {
      checks.push(check('destination', false, { ...base, code: 'DARAJA_DESTINATION_PASSKEY_UNREADABLE' }))
    }
  }

  return {
    ok: checks.every((item) => item.ok),
    environment,
    checked_at: new Date(now()).toISOString(),
    checks,
  }
}
