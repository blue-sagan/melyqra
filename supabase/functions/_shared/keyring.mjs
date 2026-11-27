// Parses an encryption keyring from an environment variable.
//
// Two accepted forms:
//   1. Compact (preferred; survives any secret store / shell quoting):
//        k2026a:<base64url 32-byte key>[,k2025b:<older key>...]
//      The FIRST entry is the active key used for new encryptions; later
//      entries are kept only so existing envelopes can still be decrypted.
//   2. JSON (legacy):
//        {"activeKeyId":"k2026a","keys":{"k2026a":"<base64url key>"}}
//
// Returns { activeKeyId, keys } or an empty object when unset/invalid, so
// callers fail closed at first use with a clear "Invalid ... keyring" error
// instead of crashing at module load.

const KEY_ID = /^[A-Za-z0-9._-]{1,32}$/
const KEY_VALUE = /^[A-Za-z0-9_-]{43}={0,1}$/

/** @param {string | undefined | null} raw @returns {{ activeKeyId?: string, keys?: Record<string, string> }} */
export function parseKeyring(raw) {
  if (typeof raw !== 'string') return {}
  const text = raw.trim()
  if (!text) return {}
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  /** @type {Record<string, string>} */
  const keys = {}
  let activeKeyId
  for (const entry of text.split(',')) {
    const separator = entry.indexOf(':')
    if (separator <= 0) return {}
    const keyId = entry.slice(0, separator).trim()
    const value = entry.slice(separator + 1).trim()
    if (!KEY_ID.test(keyId) || !KEY_VALUE.test(value) || keyId in keys) return {}
    keys[keyId] = value
    activeKeyId ??= keyId
  }
  return activeKeyId ? { activeKeyId, keys } : {}
}
