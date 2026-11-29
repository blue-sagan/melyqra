// Hosted checkout: /checkout/<session id>.
//
// Rendered standalone (no auth provider, no service worker) so it is light
// enough to live inside a merchant's iframe. It talks only to the public
// `checkout` Edge Function and reports progress to the embedding page with
// postMessage, addressed strictly to the session's registered embed_origin.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { supabaseUrl } from '../lib/supabase'
import {
  CHECKOUT_MESSAGE_SOURCE, SESSION_ID_RE, embeddingAllowed, failureMessage, framingOrigin, returnUrlWithResult,
  type CheckoutMessageBody, type CheckoutStatus,
} from '../lib/checkout-embed'
import './checkout.css'

interface PublicSession {
  id: string
  status: CheckoutStatus
  environment: 'test' | 'live'
  merchant_name: string
  amount: number
  currency: string
  account_reference: string
  description: string | null
  embed_origin: string | null
  return_url: string | null
  expires_at: string
  attempts_remaining: number
  payments_available: boolean
  payment: null | { status: string; phone_hint: string; mpesa_receipt: string | null; result_code: number | null }
}

type LoadState = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error' } | { kind: 'ready'; session: PublicSession }

const endpoint = `${supabaseUrl}/functions/v1/checkout`
const POLL_MS = 2500

function money(amount: number, currency = 'KES') {
  return `${currency} ${amount.toLocaleString('en-KE')}`
}

function sessionIdFromPath(): string | null {
  const match = /^\/checkout\/([^/]+)\/?$/.exec(window.location.pathname)
  return match && SESSION_ID_RE.test(match[1]) ? match[1] : null
}

function payError(code: string): string {
  switch (code) {
    case 'invalid_phone': return 'Enter a Safaricom number like 0712 345 678.'
    case 'rate_limited': return 'Too many attempts. Wait a minute and try again.'
    case 'checkout_expired': return 'This checkout has expired. Go back to the store and start again.'
    case 'attempts_exhausted': return 'This checkout has used all its attempts. Go back to the store and start again.'
    case 'checkout_closed': return 'This checkout is closed.'
    case 'payments_unavailable': return 'Payments are temporarily unavailable. Please try again shortly.'
    default: return 'We could not start the payment. Please try again.'
  }
}

export default function CheckoutPage() {
  const sessionId = useRef(sessionIdFromPath()).current
  const [state, setState] = useState<LoadState>(sessionId ? { kind: 'loading' } : { kind: 'missing' })
  const [phone, setPhone] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [waitingSince, setWaitingSince] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const rootRef = useRef<HTMLDivElement>(null)
  const lastPosted = useRef<string>('')
  const framed = typeof window !== 'undefined' && window.self !== window.top
  const parentOrigin = framed ? framingOrigin() : null

  useEffect(() => {
    document.title = 'Secure checkout · Melyqra Pay'
    if (framed) document.documentElement.classList.add('co-embedded')
  }, [framed])

  const session = state.kind === 'ready' ? state.session : null
  const embedOrigin = session?.embed_origin ?? null
  const allowedHere = session ? embeddingAllowed(embedOrigin, framed, parentOrigin) : true

  const post = useCallback((message: CheckoutMessageBody) => {
    if (!embedOrigin) return
    const target = framed ? window.parent : window.opener as Window | null
    if (!target) return
    try { target.postMessage({ source: CHECKOUT_MESSAGE_SOURCE, version: 1, ...message }, embedOrigin) } catch { /* parent gone */ }
  }, [embedOrigin, framed])

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!sessionId) return
    try {
      const response = await fetch(`${endpoint}/${sessionId}`, { signal, headers: { accept: 'application/json' } })
      if (response.status === 404) { setState({ kind: 'missing' }); return }
      if (!response.ok) { setState((current) => current.kind === 'ready' ? current : { kind: 'error' }); return }
      const next = await response.json() as PublicSession
      setState({ kind: 'ready', session: next })
    } catch (error) {
      if ((error as Error).name === 'AbortError') return
      setState((current) => current.kind === 'ready' ? current : { kind: 'error' })
    }
  }, [sessionId])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // Poll while a payment is in flight.
  const processing = session?.status === 'processing'
  useEffect(() => {
    if (!processing) { setWaitingSince(null); return }
    setWaitingSince((current) => current ?? Date.now())
    const timer = window.setInterval(() => { void load(); setNow(Date.now()) }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [processing, load])

  // Tell the embedding page what happened (once per distinct state).
  useEffect(() => {
    if (!session || !allowedHere) return
    const key = `${session.status}:${session.payment?.status ?? ''}`
    if (lastPosted.current === key) return
    const first = lastPosted.current === ''
    lastPosted.current = key
    if (first) post({ type: 'ready', session_id: session.id, status: session.status })
    else post({ type: 'status', session_id: session.id, status: session.status })
    if (session.status === 'paid') post({ type: 'paid', session_id: session.id, status: 'paid', mpesa_receipt: session.payment?.mpesa_receipt ?? null })
    else if (!first && session.payment && ['failed', 'cancelled', 'expired'].includes(session.payment.status)) {
      post({ type: 'failed', session_id: session.id, status: session.status, result_code: session.payment.result_code })
    }
  }, [session, allowedHere, post])

  // Keep the parent iframe sized to the content.
  useLayoutEffect(() => {
    const node = rootRef.current
    if (!node || !session || !framed || !allowedHere) return
    let last = 0
    const send = () => {
      const height = Math.ceil(node.getBoundingClientRect().height)
      if (height === last) return
      last = height
      post({ type: 'resize', session_id: session.id, height })
    }
    send()
    const observer = new ResizeObserver(send)
    observer.observe(node)
    return () => observer.disconnect()
  }, [session, framed, allowedHere, post])

  // Full-page checkout: send the shopper back to the store once paid.
  const returnUrl = session?.return_url && !framed && session.status === 'paid' ? returnUrlWithResult(session.return_url, session.id, 'paid') : null
  useEffect(() => {
    if (!returnUrl) return
    const timer = window.setTimeout(() => { window.location.assign(returnUrl) }, 4000)
    return () => window.clearTimeout(timer)
  }, [returnUrl])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!session || submitting) return
    setFormError('')
    const digits = phone.replace(/[\s()+-]/g, '')
    if (!/^(?:254|0)?[71]\d{8}$/.test(digits)) { setFormError(payError('invalid_phone')); return }
    setSubmitting(true)
    try {
      const response = await fetch(`${endpoint}/${session.id}/pay`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string }
        setFormError(payError(body.error ?? ''))
      }
      await load()
    } catch {
      setFormError(payError(''))
    } finally {
      setSubmitting(false)
    }
  }

  return <div className={`co-page ${framed ? 'co-framed' : ''}`}>
    <div className="co-card" ref={rootRef}>
      {state.kind === 'loading' && <div className="co-state" aria-live="polite"><span className="co-spinner" aria-hidden="true" /><p>Loading checkout…</p></div>}
      {state.kind === 'missing' && <Message title="Checkout not found" body="This payment link is invalid or has been removed. Go back to the store and try again." tone="muted" />}
      {state.kind === 'error' && <Message title="Can’t reach Melyqra Pay" body="Check your connection and reload this page." tone="muted" action={<button className="co-secondary" onClick={() => { setState({ kind: 'loading' }); void load() }}>Try again</button>} />}
      {session && !allowedHere && <Message title="Checkout can’t open here" body="This store isn’t registered to embed this checkout. Open it in a new tab instead." tone="muted" action={<a className="co-secondary" href={window.location.href} target="_blank" rel="noopener noreferrer">Open secure checkout</a>} />}
      {session && allowedHere && <>
        <header className="co-header">
          <div>
            <span className="co-merchant">{session.merchant_name}</span>
            {session.description && <span className="co-desc">{session.description}</span>}
          </div>
          {session.environment === 'test' && <span className="co-badge">TEST MODE</span>}
        </header>
        <div className="co-amount" aria-label={`Amount ${money(session.amount, session.currency)}`}>
          <small>{session.currency}</small>{session.amount.toLocaleString('en-KE')}
        </div>
        <div className="co-meta"><span>Reference</span><b>{session.account_reference}</b></div>

        {session.status === 'paid' && <div className="co-result co-success" role="status">
          <span className="co-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg></span>
          <h2>Payment received</h2>
          <p>{money(session.amount, session.currency)} paid to {session.merchant_name}.</p>
          {session.payment?.mpesa_receipt && <p className="co-receipt">M-Pesa receipt <b>{session.payment.mpesa_receipt}</b></p>}
          {returnUrl ? <a className="co-primary" href={returnUrl}>Return to store</a> : <p className="co-hint">{framed ? 'The store will continue automatically.' : 'You can close this page.'}</p>}
        </div>}

        {session.status === 'processing' && <div className="co-result" role="status" aria-live="polite">
          <span className="co-phone" aria-hidden="true"><span className="co-pulse" /></span>
          <h2>Check your phone</h2>
          <p>We sent an M-Pesa prompt to <b>{session.payment?.phone_hint ?? 'your phone'}</b>. Enter your M-Pesa PIN to pay {money(session.amount, session.currency)}.</p>
          <p className="co-hint"><span className="co-spinner small" aria-hidden="true" /> Waiting for confirmation…</p>
          {waitingSince !== null && now - waitingSince > 40_000 && <p className="co-hint">No prompt? Make sure the phone is on and unlocked. If it times out you can try again.</p>}
        </div>}

        {session.status === 'open' && <form className="co-form" onSubmit={submit} noValidate>
          {session.payment && ['failed', 'cancelled', 'expired'].includes(session.payment.status) && <div className="co-alert" role="alert">
            <b>{failureMessage(session.payment.result_code)}</b>
            <span>You can try again ({session.attempts_remaining} {session.attempts_remaining === 1 ? 'attempt' : 'attempts'} left).</span>
          </div>}
          <label htmlFor="co-phone">M-Pesa phone number</label>
          <input id="co-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={submitting || !session.payments_available} aria-invalid={formError ? true : undefined} aria-describedby={formError ? 'co-phone-error' : 'co-phone-help'} required />
          {formError ? <p className="co-error" id="co-phone-error" role="alert">{formError}</p> : <p className="co-help" id="co-phone-help">You’ll get a prompt on this phone to enter your M-Pesa PIN.</p>}
          <button className="co-primary" type="submit" disabled={submitting || !session.payments_available}>
            {submitting ? <><span className="co-spinner small light" aria-hidden="true" /> Sending prompt…</> : `Pay ${money(session.amount, session.currency)}`}
          </button>
          {!session.payments_available && <p className="co-help">Payments are temporarily unavailable. Please try again shortly.</p>}
        </form>}

        {['failed', 'expired', 'cancelled'].includes(session.status) && <Message
          title={session.status === 'expired' ? 'Checkout expired' : session.status === 'cancelled' ? 'Checkout cancelled' : 'Payment not completed'}
          body={session.status === 'failed' ? `${failureMessage(session.payment?.result_code)} This checkout has no attempts left. Go back to the store to start again.` : 'Go back to the store to start a new checkout.'}
          tone="muted" />}
      </>}
      <footer className="co-footer">
        <img src="/brand/melyqra-pay-mark.png" width="18" height="18" alt="" />
        <span>Secured by <b>Melyqra Pay</b> · M-Pesa</span>
      </footer>
    </div>
  </div>
}

function Message({ title, body, tone, action }: { title: string; body: string; tone: 'muted'; action?: ReactNode }) {
  return <div className={`co-state ${tone}`} role="status">
    <h2>{title}</h2>
    <p>{body}</p>
    {action}
  </div>
}
