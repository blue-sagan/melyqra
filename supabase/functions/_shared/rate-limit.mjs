// Rate limiting helpers for the merchant API.
//
// Two layers: an in-memory sliding window for single-instance deployments
// and tests, and a database-backed bucket (see the
// `check_api_rate_limit` RPC) for multi-instance Edge Functions. The
// payment-intent handler prefers the database check when provided.

export function createRateLimiter({ limit = 120, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map()
  return Object.freeze({
    check(key) {
      const current = now()
      const windowStart = current - windowMs
      const timestamps = (hits.get(key) ?? []).filter((ts) => ts > windowStart)
      if (timestamps.length >= limit) {
        hits.set(key, timestamps)
        return false
      }
      timestamps.push(current)
      hits.set(key, timestamps)
      return true
    },
    reset(key) {
      hits.delete(key)
    },
  })
}

// Parse a `Retry-After` header value (seconds) from a provider response.
export function parseRetryAfterSeconds(value) {
  if (value == null) return null
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) return null
  return Math.min(3600, Math.floor(seconds))
}
