const ALLOWED_TRANSITIONS = Object.freeze({
  created: new Set(['pending', 'failed', 'cancelled', 'expired']),
  pending: new Set(['succeeded', 'failed', 'cancelled', 'expired', 'reversed']),
  succeeded: new Set(['reversed']),
  failed: new Set(),
  cancelled: new Set(),
  expired: new Set(),
  reversed: new Set(),
})

export function normalizeKenyanPhone(value) {
  if (typeof value !== 'string') throw new TypeError('Phone number must be a string')
  const digits = value.trim().replace(/[\s()+-]/g, '')
  const normalized = digits.startsWith('0') ? `254${digits.slice(1)}` : digits.startsWith('7') || digits.startsWith('1') ? `254${digits}` : digits
  if (!/^254[71]\d{8}$/.test(normalized)) throw new RangeError('Phone number must be a valid Kenyan mobile number')
  return normalized
}

export function validatePaymentRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Request body must be an object')
  const { amount, phone, reference, description } = input
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 250_000) throw new RangeError('Amount must be a whole KES value between 1 and 250000')
  if (reference != null && (typeof reference !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(reference))) throw new RangeError('Reference must be 1–64 safe characters')
  if (description != null && (typeof description !== 'string' || description.trim().length < 1 || description.length > 120)) throw new RangeError('Description must be 1–120 characters')
  return Object.freeze({ amount, currency: 'KES', phone: normalizeKenyanPhone(phone), reference: reference ?? null, description: description?.trim() ?? null })
}

export function assertPaymentTransition(current, next) {
  if (!ALLOWED_TRANSITIONS[current]) throw new RangeError('Unknown current payment status')
  if (!ALLOWED_TRANSITIONS[current].has(next)) throw new RangeError(`Invalid payment transition: ${current} -> ${next}`)
  return true
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  let difference = a.length ^ b.length
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return difference === 0
}

export function canonicalRequestHash(request) {
  return JSON.stringify({ amount: request.amount, currency: request.currency, phone: request.phone, reference: request.reference ?? null, description: request.description ?? null })
}
