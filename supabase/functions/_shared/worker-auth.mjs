// Worker authentication: a high-entropy shared secret presented in the
// `x-melyqra-worker-secret` header. The secret is compared in constant time
// and never compared against an empty expected value.

import { constantTimeEqualBytes, sha256Bytes } from './payment-core.mjs'

export async function verifyWorkerSecret(provided, expected) {
  if (typeof provided !== 'string' || provided.length < 32) return false
  if (typeof expected !== 'string' || expected.length < 32) return false
  const [providedHash, expectedHash] = await Promise.all([sha256Bytes(provided), sha256Bytes(expected)])
  return constantTimeEqualBytes(providedHash, expectedHash)
}

export function workerSecretGuard(workerSecret) {
  return async function guard(request) {
    if (request.method !== 'POST' || request.headers.has('origin')) return { ok: false, status: 405, body: { error: 'method_not_allowed' } }
    const provided = request.headers.get('x-melyqra-worker-secret')
    if (!(await verifyWorkerSecret(provided, workerSecret))) return { ok: false, status: 401, body: { error: 'unauthorized' } }
    return { ok: true }
  }
}
