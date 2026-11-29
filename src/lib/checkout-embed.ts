// Shared protocol between the hosted checkout page (/checkout/<id>) and the
// merchant page that embeds it via public/embed.js. Messages only ever flow checkout -> parent, and the checkout
// page posts them to the session's registered embed_origin only.

export const CHECKOUT_MESSAGE_SOURCE = 'melyqra-checkout'
export const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_-]{32,64}$/

export type CheckoutStatus = 'open' | 'processing' | 'paid' | 'failed' | 'expired' | 'cancelled'

export type CheckoutMessage =
  | { source: typeof CHECKOUT_MESSAGE_SOURCE; version: 1; type: 'ready'; session_id: string; status: CheckoutStatus }
  | { source: typeof CHECKOUT_MESSAGE_SOURCE; version: 1; type: 'resize'; session_id: string; height: number }
  | { source: typeof CHECKOUT_MESSAGE_SOURCE; version: 1; type: 'status'; session_id: string; status: CheckoutStatus }
  | { source: typeof CHECKOUT_MESSAGE_SOURCE; version: 1; type: 'paid'; session_id: string; status: 'paid'; mpesa_receipt: string | null }
  | { source: typeof CHECKOUT_MESSAGE_SOURCE; version: 1; type: 'failed'; session_id: string; status: CheckoutStatus; result_code: number | null }

/** A message before the source/version envelope is added (distributes over the union). */
export type CheckoutMessageBody = CheckoutMessage extends infer M ? M extends CheckoutMessage ? Omit<M, 'source' | 'version'> : never : never

export function isCheckoutMessage(data: unknown, sessionId?: string): data is CheckoutMessage {
  if (!data || typeof data !== 'object') return false
  const message = data as Record<string, unknown>
  if (message.source !== CHECKOUT_MESSAGE_SOURCE || message.version !== 1) return false
  if (typeof message.type !== 'string' || typeof message.session_id !== 'string') return false
  return sessionId === undefined || message.session_id === sessionId
}

/**
 * Origin of the page framing us, if the browser tells us. Chrome/Safari expose
 * location.ancestorOrigins; elsewhere the referrer's origin is the best hint.
 */
export function framingOrigin(win: Window = window): string | null {
  if (win.self === win.top) return null
  const ancestors = (win.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins
  if (ancestors && ancestors.length > 0) return ancestors[0]
  try {
    return win.document.referrer ? new URL(win.document.referrer).origin : null
  } catch {
    return null
  }
}

/**
 * Whether the checkout may render inside the current frame. Top-level pages are
 * always fine. Framed checkouts need a registered embed_origin, and when the
 * browser reveals the parent origin it must match exactly.
 */
export function embeddingAllowed(embedOrigin: string | null, framed: boolean, parentOrigin: string | null): boolean {
  if (!framed) return true
  if (!embedOrigin) return false
  if (parentOrigin == null) return true
  return parentOrigin === embedOrigin
}

/** Where the shopper goes after a full-page checkout. */
export function returnUrlWithResult(returnUrl: string, sessionId: string, status: CheckoutStatus): string {
  const url = new URL(returnUrl)
  url.searchParams.set('checkout_session', sessionId)
  url.searchParams.set('status', status)
  return url.toString()
}

/** Friendly copy for Daraja ResultCodes a shopper can act on. */
export function failureMessage(resultCode: number | null | undefined): string {
  switch (resultCode) {
    case 1032: return 'You cancelled the M-Pesa prompt.'
    case 1037: return 'The M-Pesa prompt timed out before a PIN was entered.'
    case 2001: return 'The M-Pesa PIN was incorrect.'
    case 1: return 'Your M-Pesa balance was not enough for this payment.'
    case 1025: case 9999: return 'M-Pesa could not send the prompt. Please try again.'
    case 1001: return 'Another M-Pesa transaction is in progress on this phone. Wait a moment and retry.'
    default: return 'The payment did not go through.'
  }
}
