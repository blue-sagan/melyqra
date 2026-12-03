// Dashboard tools for checking that M-Pesa works:
//   • DarajaConnectionPanel — "Test connection": proves the Daraja credentials
//     and stored passkeys without moving money.
//   • TestPaymentView — sends a small STK Push and follows it live.
//   • PaymentTracker — the live, step-by-step status of one payment.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, type DarajaCheckItem, type DarajaCheckReport, type Destination, type PaymentStatusSnapshot, type TokenGetter } from '../api'
import { errorMessage, formatDate, money } from '../lib/format'
import { describePaymentProgress, explainDarajaCode } from '../../supabase/functions/_shared/daraja-explain.mjs'

const POLL_MS = 2500
const POLL_LIMIT_MS = 4 * 60_000
export const SANDBOX_TEST_PHONE = '254708374149'

function checkLabel(item: DarajaCheckItem): string {
  switch (item.id) {
    case 'config': return 'Gateway settings'
    case 'worker': return 'Payment sender'
    case 'oauth': return 'Safaricom login (consumer key & secret)'
    case 'destinations': return 'Shortcodes'
    case 'destination': return `${item.type === 'buygoods' ? 'Till' : 'Paybill'} ${item.shortcode ?? ''} — stored passkey`
    default: return 'Check'
  }
}

function okDetail(item: DarajaCheckItem, environment: string): string {
  switch (item.id) {
    case 'config': return `Callback, encryption key and ${environment} environment are set.`
    case 'worker': return 'M-Pesa prompts are being sent.'
    case 'oauth': return `Safaricom accepted the credentials${item.latency_ms != null ? ` (${item.latency_ms} ms)` : ''}.`
    case 'destination': return 'Encrypted and readable. Safaricom confirms the passkey on the first test payment.'
    default: return 'OK'
  }
}

function Mark({ ok }: { ok: boolean }) {
  return <span className={`dj-mark ${ok ? 'ok' : 'bad'}`} aria-hidden="true">
    <svg viewBox="0 0 24 24">{ok ? <path d="m5 12.5 4.5 4.5L19 7.5" /> : <><path d="M7 7l10 10" /><path d="M17 7 7 17" /></>}</svg>
  </span>
}

export function DarajaConnectionPanel({ getToken, onOpenTestPayment, onReportChange }: { getToken: TokenGetter; onOpenTestPayment?: () => void; onReportChange?: (report: DarajaCheckReport | null) => void }) {
  const [report, setReport] = useState<DarajaCheckReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run() {
    setBusy(true)
    setError('')
    try {
      const nextReport = await api.darajaCheck(getToken)
      setReport(nextReport)
      onReportChange?.(nextReport)
    } catch (checkError) {
      setReport(null)
      onReportChange?.(null)
      setError(errorMessage(checkError))
    } finally {
      setBusy(false)
    }
  }

  return <section className="panel dj-panel" aria-labelledby="dj-title">
    <div className="panel-heading">
      <div><h2 id="dj-title">M-Pesa connection</h2><p>Checks your Daraja credentials and saved shortcodes. No money is moved.</p></div>
      <button className="primary-action" onClick={() => void run()} disabled={busy} aria-describedby="dj-title">{busy ? <><span className="dj-spinner" aria-hidden="true" /> Testing…</> : report ? 'Test again' : 'Test connection'}</button>
    </div>
    {error && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><small>{error}</small></div></div>}
    {!report && !error && !busy && <p className="dj-intro">Run this after adding or changing the Daraja consumer key, consumer secret or a shortcode. It takes a few seconds.</p>}
    {report && <div aria-live="polite">
      <div className={`dj-summary ${report.ok ? 'ok' : 'bad'}`}>
        <Mark ok={report.ok} />
        <div>
          <b>{report.ok ? report.environment === 'sandbox' ? 'Sandbox connection verified' : 'Production connection verified' : 'Something needs attention'}</b>
          <small>{report.environment === 'production' ? 'LIVE' : 'SANDBOX'} · checked {formatDate(report.checked_at)}</small>
        </div>
        {report.ok && report.environment === 'sandbox' && onOpenTestPayment && <button className="retry-button" onClick={onOpenTestPayment}>Send sandbox test</button>}
        {report.ok && report.environment === 'production' && <small className="dj-live-blocked">Production credentials detected. Sandbox test is unavailable, and live payments remain disabled by Melyqra.</small>}
      </div>
      <ul className="dj-list">
        {report.checks.map((item, index) => {
          const codes = item.codes?.length ? item.codes : item.code ? [item.code] : []
          return <li key={`${item.id}-${item.destination_id ?? index}`} className={item.ok ? 'ok' : 'bad'}>
            <Mark ok={item.ok} />
            <div>
              <b>{checkLabel(item)}</b>
              {item.ok ? <small>{okDetail(item, report.environment)}</small> : codes.map((code) => {
                const explained = explainDarajaCode(code)
                return <p key={code} className="dj-problem"><strong>{explained.title}.</strong> {explained.hint}</p>
              })}
            </div>
          </li>
        })}
      </ul>
    </div>}
  </section>
}

export function PaymentTracker({ getToken, paymentId, onDone, compact = false }: { getToken: TokenGetter; paymentId: string; onDone?: () => void; compact?: boolean }) {
  const [snapshot, setSnapshot] = useState<PaymentStatusSnapshot | null>(null)
  const [error, setError] = useState('')
  const [stalled, setStalled] = useState(false)
  const started = useRef(Date.now())
  const finished = useRef(false)

  const load = useCallback(async () => {
    try {
      const next = await api.paymentStatus(getToken, paymentId)
      setSnapshot(next)
      setError('')
      return next
    } catch (loadError) {
      setError(errorMessage(loadError))
      return null
    }
  }, [getToken, paymentId])

  const progress = snapshot ? describePaymentProgress(snapshot) : null
  const working = !snapshot || progress?.phase === 'working'

  useEffect(() => {
    started.current = Date.now()
    finished.current = false
    setSnapshot(null)
    setStalled(false)
    void load()
  }, [load])

  useEffect(() => {
    if (!working || stalled) return
    const timer = window.setInterval(() => {
      if (Date.now() - started.current > POLL_LIMIT_MS) { setStalled(true); return }
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [working, stalled, load])

  useEffect(() => {
    if (progress && progress.phase !== 'working' && !finished.current) {
      finished.current = true
      onDone?.()
    }
  }, [progress, onDone])

  return <div className={`pt-card ${progress?.phase ?? 'working'} ${compact ? 'compact' : ''}`} role="status" aria-live="polite">
    {!snapshot && !error && <p className="pt-loading"><span className="dj-spinner" aria-hidden="true" /> Loading payment…</p>}
    {error && !snapshot && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><small>{error}</small></div></div>}
    {snapshot && progress && <>
      <div className="pt-head">
        <span className={`pt-badge ${progress.phase}`} aria-hidden="true">
          {progress.phase === 'paid' ? <svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
            : progress.phase === 'failed' ? <svg viewBox="0 0 24 24"><path d="M7 7l10 10" /><path d="M17 7 7 17" /></svg>
              : <span className="pt-pulse" />}
        </span>
        <div>
          <h3>{progress.headline}</h3>
          <p>{progress.detail}</p>
        </div>
      </div>
      <ol className="pt-steps" aria-label="Payment progress">
        {progress.steps.map((step) => <li key={step.id} className={step.state}>
          <span className="pt-dot" aria-hidden="true" />
          <span>{step.label}<span className="sr-only"> — {step.state === 'done' ? 'done' : step.state === 'current' ? 'in progress' : step.state === 'failed' ? 'failed' : 'not started'}</span></span>
        </li>)}
      </ol>
      <dl className="pt-facts">
        <div><dt>Amount</dt><dd>{money(snapshot.amount, snapshot.currency)}</dd></div>
        <div><dt>Phone</dt><dd>{snapshot.phone}</dd></div>
        <div><dt>Reference</dt><dd>{snapshot.account_reference}</dd></div>
        {snapshot.mpesa_receipt && <div><dt>M-Pesa receipt</dt><dd><code>{snapshot.mpesa_receipt}</code></dd></div>}
        {progress.code && progress.phase !== 'paid' && <div><dt>Code</dt><dd><code>{progress.code}</code></dd></div>}
        <div><dt>Started</dt><dd>{formatDate(snapshot.created_at)}</dd></div>
      </dl>
      {working && !stalled && <p className="pt-hint"><span className="dj-spinner" aria-hidden="true" /> Updating automatically…</p>}
      {working && stalled && <p className="pt-hint">Still waiting after 4 minutes. The final result will appear in Transactions. <button className="text-action" onClick={() => { started.current = Date.now(); setStalled(false); void load() }}>Keep watching</button></p>}
    </>}
  </div>
}

function newIdempotencyKey() {
  const random = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `dashboard-test-${random}`
}

export function TestPaymentView({ getToken, connectionReport, canVerifyEnvironment, onGoToSettings, onPaymentFinished }: { getToken: TokenGetter; connectionReport: Pick<DarajaCheckReport, 'ok' | 'environment'> | null; canVerifyEnvironment: boolean; onGoToSettings: () => void; onPaymentFinished?: () => void }) {
  const [destinations, setDestinations] = useState<Destination[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [form, setForm] = useState({ destination_id: '', phone: SANDBOX_TEST_PHONE, amount: '1', account_reference: 'TEST' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [paymentId, setPaymentId] = useState<string | null>(null)
  const idempotencyKey = useRef(newIdempotencyKey())
  const sandboxVerified = connectionReport?.ok === true && connectionReport?.environment === 'sandbox'

  useEffect(() => {
    let live = true
    api.destinations(getToken)
      .then(({ destinations: list }) => {
        if (!live) return
        const active = list.filter((destination) => destination.status === 'active')
        setDestinations(active)
        setForm((current) => ({ ...current, destination_id: current.destination_id || active[0]?.id || '' }))
      })
      .catch((error) => { if (live) setLoadError(errorMessage(error)) })
    return () => { live = false }
  }, [getToken])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    const amount = Number(form.amount)
    if (!Number.isInteger(amount) || amount < 1 || amount > 250_000) { setError('Enter a whole amount from 1 to 250,000.'); return }
    if (!/^[A-Za-z0-9._-]{1,12}$/.test(form.account_reference)) { setError('Use up to 12 letters, numbers, dots, dashes or underscores for the reference.'); return }
    if (!/^(?:\+?254|0)?[71]\d{8}$/.test(form.phone.replace(/[\s()-]/g, ''))) { setError('Enter a Safaricom number like 0712 345 678 or 254712345678.'); return }
    setBusy(true)
    try {
      const result = await api.createIntent(getToken, {
        destination_id: form.destination_id,
        amount,
        phone: form.phone,
        account_reference: form.account_reference,
        description: 'Dashboard test',
      }, idempotencyKey.current)
      setPaymentId(result.id)
    } catch (createError) {
      if (createError instanceof ApiError && createError.code === 'idempotency_key_conflict') idempotencyKey.current = newIdempotencyKey()
      setError(errorMessage(createError))
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    idempotencyKey.current = newIdempotencyKey()
    setPaymentId(null)
    setError('')
  }

  return <section className="panel tp-panel" aria-labelledby="tp-title">
    <div className="panel-heading"><div><h2 id="tp-title">Send a test payment</h2><p>Sends an M-Pesa prompt to a phone and shows each step live.</p></div></div>
    {loadError && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><small>{loadError}</small></div></div>}
    {destinations && destinations.length === 0 && <div className="tp-empty">
      <p><b>Add a shortcode first.</b> A test payment needs an active Paybill or Till number with its passkey.</p>
      {canVerifyEnvironment && <button className="primary-action" onClick={onGoToSettings}>Go to Business settings</button>}
    </div>}
    {destinations && destinations.length > 0 && !sandboxVerified && !paymentId && <div className="tp-empty">
      <p><b>Sandbox environment has not been verified.</b> Sandbox payment is available only after a successful sandbox connection check. {connectionReport?.environment === 'production' ? 'Production credentials detected. Do not send the sandbox test number to a production shortcode.' : canVerifyEnvironment ? 'Run the no-money connection check in Business settings. The sandbox test becomes available only after every check passes.' : 'Ask a workspace owner or admin to verify the sandbox connection in Business settings before you run a test payment.'}</p>
      {canVerifyEnvironment && <button className="primary-action" onClick={onGoToSettings}>Go to Business settings</button>}
    </div>}
    {paymentId ? <>
      <PaymentTracker getToken={getToken} paymentId={paymentId} onDone={onPaymentFinished} />
      <div className="tp-actions"><button className="retry-button" onClick={reset}>Send another test</button></div>
    </> : destinations && destinations.length > 0 && sandboxVerified && <form className="tp-form" onSubmit={(event) => void submit(event)} noValidate>
      <div className="tp-note" role="note">
        <b>Verified sandbox:</b> use Safaricom’s test number <button type="button" className="text-action" onClick={() => setForm({ ...form, phone: SANDBOX_TEST_PHONE })}>{SANDBOX_TEST_PHONE}</button>. No real money moves in this sandbox environment.
      </div>
      <label>Shortcode
        <select className="field-input" value={form.destination_id} onChange={(event) => setForm({ ...form, destination_id: event.target.value })} required>
          {destinations.map((destination) => <option key={destination.id} value={destination.id}>{destination.type === 'buygoods' ? 'Till' : 'Paybill'} {destination.shortcode}</option>)}
        </select>
      </label>
      <label>Phone number
        <input className="field-input" type="tel" inputMode="tel" autoComplete="off" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} required />
      </label>
      <div className="tp-row">
        <label>Amount (KES)
          <input className="field-input" type="number" inputMode="numeric" min={1} max={250000} step={1} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
        </label>
        <label>Reference
          <input className="field-input" value={form.account_reference} maxLength={12} onChange={(event) => setForm({ ...form, account_reference: event.target.value })} required />
        </label>
      </div>
      {error && <p className="tp-error" role="alert">{error}</p>}
      <button className="primary-action tp-submit" disabled={busy || !form.destination_id}>{busy ? <><span className="dj-spinner light" aria-hidden="true" /> Sending…</> : `Send prompt for ${money(Number(form.amount) || 0)}`}</button>
    </form>}
    {!destinations && !loadError && <p className="pt-loading"><span className="dj-spinner" aria-hidden="true" /> Loading shortcodes…</p>}
  </section>
}
