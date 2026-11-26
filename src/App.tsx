import { useEffect, useMemo, useState } from 'react'
import { Show, SignInButton, SignUpButton, UserButton, useAuth } from '@clerk/react'
import { can } from '../supabase/functions/_shared/merchant-permissions.mjs'
import './App.css'
import { api, ApiError } from './api'

// Kept in sync with supabase/functions/_shared/merchant-permissions.mjs;
// the server always enforces the authoritative matrix.
type MerchantRole = 'owner' | 'admin' | 'developer' | 'finance' | 'operations' | 'analyst'

type TokenGetter = () => Promise<string | null>
type View = 'overview' | 'transactions' | 'team' | 'api-keys' | 'refunds' | 'settlements'

const clerkKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL

function money(amount: number, currency = 'KES') {
  return new Intl.NumberFormat('en-KE', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'no_membership') return 'Your account is not linked to a merchant workspace yet. Ask an owner to invite you.'
    if (error.code === 'insufficient_permission') return 'Your role does not permit this action.'
    if (error.code === 'rate_limited') return 'Too many requests. Wait a minute and try again.'
    return error.code.replace(/_/g, ' ')
  }
  return 'Unexpected error.'
}

interface PaymentRow {
  id: string
  merchant_reference: string | null
  amount: number
  currency: string
  status: string
  created_at: string
  phone?: string
  account_reference?: string
}

function AuthenticatedDashboard() {
  const { getToken: getClerkToken, userId } = useAuth()
  const getToken = useMemo(() => async () => getClerkToken(), [getClerkToken]) as TokenGetter
  const [view, setView] = useState<View>('overview')
  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [role, setRole] = useState<MerchantRole>('analyst')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshId, setRefreshId] = useState(0)

  useEffect(() => {
    let live = true
    async function load() {
      setLoading(true)
      setError('')
      try {
        const data = await api.payments(getToken)
        if (!live) return
        setPayments(data.payments)
        setRole(data.viewer.role as MerchantRole)
      } catch (loadError) {
        if (!live) return
        setError(errorMessage(loadError))
      } finally {
        if (live) setLoading(false)
      }
    }
    void load()
    return () => { live = false }
  }, [getToken, userId, refreshId])

  const successful = payments.filter((payment) => payment.status === 'succeeded')
  const failed = payments.filter((payment) => payment.status === 'failed')
  const pending = payments.filter((payment) => ['created', 'pending'].includes(payment.status))
  const paidVolume = successful.reduce((sum, payment) => sum + payment.amount, 0)

  const views: { id: View; label: string; icon: string; visible: boolean; count?: number }[] = [
    { id: 'overview', label: 'Overview', icon: '◫', visible: true },
    { id: 'transactions', label: 'Transactions', icon: '⇄', visible: true, count: payments.length },
    { id: 'refunds', label: 'Refunds', icon: '↩', visible: can(role, 'refunds:request') || can(role, 'refunds:approve') || can(role, 'refunds:execute') },
    { id: 'settlements', label: 'Settlements', icon: '▤', visible: can(role, 'settlements:read') },
    { id: 'api-keys', label: 'API keys', icon: '⚿', visible: can(role, 'api_keys:manage') || can(role, 'api_keys:manage_test') },
    { id: 'team', label: 'Team', icon: '◇', visible: true },
  ]

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#overview" aria-label="Melyqra home"><span className="brand-accent" aria-hidden="true" /><span>MELYQRA<small>PAYMENT INFRASTRUCTURE</small></span></a>
      <div className="workspace-label">WORKSPACE</div>
      <div className="merchant-switch"><span className="merchant-avatar">{role.slice(0, 1).toUpperCase()}</span><span><b>{role} workspace</b><small>Server-verified membership</small></span></div>
      <div className="nav-label">PAYMENTS</div>
      {views.filter((item) => item.visible).map((item) =>
        <button key={item.id} className={`nav-item ${view === item.id ? 'active' : ''}`} onClick={() => setView(item.id)}>
          <span className="nav-icon">{item.icon}</span> {item.label}{item.count !== undefined && <span className="nav-count">{item.count}</span>}
        </button>)}
      <div className="nav-label spaced">ACCOUNT</div>
      <div className="sidebar-note"><span className="secure-dot" /> Secure connection<br /><small>Clerk session · verified membership</small></div>
      <div className="sidebar-footer"><span className="secure-dot" /><span><b>Protected workspace</b><small>Roles enforced server-side</small></span></div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>{views.find((item) => item.id === view)?.label ?? view}</b></div><div className="top-actions"><span className="environment"><i /> {role.toUpperCase()}</span><div className="divider" /><UserButton /></div></header>
      <div className="content">
        <div className="welcome-row"><div><div className="eyebrow">MELYQRA MERCHANT WORKSPACE <span className="live-label"><i /> VERIFIED SESSION</span></div><h1>{views.find((item) => item.id === view)?.label ?? 'Overview'}</h1><p className="subtitle">A clear view of payments moving through your business.</p></div><div className="range-select" aria-label="Record coverage">Latest 200 records</div></div>

        {error && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><b>Request failed</b><small>{error}</small></div><button className="retry-button" onClick={() => setRefreshId((current) => current + 1)}>Refresh</button></div>}

        {view === 'overview' && <>
          <section className="metrics-grid" aria-label="Payment metrics">
            <Metric title="PAYMENT VOLUME" value={loading ? '—' : money(paidVolume)} change="Successful total in loaded records" icon="↗" tone="gold" />
            <Metric title="SUCCESSFUL PAYMENTS" value={loading ? '—' : successful.length.toLocaleString('en-KE')} change="In the latest 200 visible records" icon="✓" tone="green" />
            <Metric title="PENDING PAYMENTS" value={loading ? '—' : pending.length.toLocaleString('en-KE')} change="In the latest 200 visible records" icon="◷" tone="amber" />
            <Metric title="FAILED PAYMENTS" value={loading ? '—' : failed.length.toLocaleString('en-KE')} change="In the latest 200 visible records" icon="×" tone="red" />
          </section>
          <section className="panel transaction-panel"><div className="panel-heading"><div><h2>Recent transactions</h2><p>Latest payment activity from your account</p></div><button className="text-action" onClick={() => setView('transactions')}>View records <span>→</span></button></div><TransactionTable payments={payments.slice(0, 6)} loading={loading} /></section>
          <section className="trust-row"><span className="lock" aria-hidden="true">◈</span><span>Payments verified with Safaricom before settlement</span><span className="trust-divider" aria-hidden="true">·</span><span>Roles enforced on the server</span>{!loading && !error && <span className="trust-status"><i /> Connected to Melyqra</span>}</section>
        </>}
        {view === 'transactions' && <TransactionsView payments={payments} loading={loading} onRefresh={() => setRefreshId((current) => current + 1)} getToken={getToken} role={role} />}
        {view === 'team' && <TeamView getToken={getToken} role={role} />}
        {view === 'api-keys' && <ApiKeysView getToken={getToken} role={role} />}
        {view === 'refunds' && <RefundsView getToken={getToken} role={role} payments={payments} />}
        {view === 'settlements' && <SettlementsView getToken={getToken} role={role} />}
        <footer className="page-footer"><span>© 2026 Melyqra</span><span>Independent payment infrastructure for Kenya</span></footer>
      </div>
    </main>
  </div>
}

function TransactionsView({ payments, loading, onRefresh, getToken, role }: { payments: PaymentRow[]; loading: boolean; onRefresh: () => void; getToken: TokenGetter; role: MerchantRole }) {
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof api.payment>> | null>(null)
  const [detailError, setDetailError] = useState('')

  useEffect(() => {
    if (!selected) { setDetail(null); return }
    let live = true
    setDetailError('')
    api.payment(getToken, selected)
      .then((data) => { if (live) setDetail(data) })
      .catch((error) => { if (live) setDetailError(errorMessage(error)) })
    return () => { live = false }
  }, [selected, getToken])

  return <section className="panel transaction-panel full-transactions">
    <div className="panel-heading"><div><h2>All transactions</h2><p>Showing the latest records permitted for this merchant</p></div><button className="text-action" onClick={onRefresh}>Refresh records <span>↻</span></button></div>
    <TransactionTable payments={payments} loading={loading} onSelect={setSelected} />
    {selected && <div className="payment-detail">
      <div className="panel-heading"><div><h2>Payment {selected.slice(0, 8)}…</h2><p>Immutable event history</p></div><button className="text-action" onClick={() => setSelected(null)}>Close <span>×</span></button></div>
      {detailError && <div className="notice error-notice" role="alert"><span>!</span><div><small>{detailError}</small></div></div>}
      {detail && <>
        <div className="detail-grid">
          <span>Status</span><span className={`status-pill ${detail.payment.status}`}><i />{detail.payment.status}</span>
          <span>Amount</span><span>{money(detail.payment.amount, detail.payment.currency)}</span>
          <span>Phone</span><span>{detail.payment.phone}</span>
          <span>Account reference</span><span>{detail.payment.account_reference}</span>
          <span>Verified</span><span>{detail.payment.verified_at ? `${formatDate(detail.payment.verified_at)} · ${detail.payment.verification_source}` : 'not yet verified'}</span>
          <span>Created</span><span>{formatDate(detail.payment.created_at)}</span>
        </div>
        {can(role, 'payments:read') && <EventTable events={detail.events} />}
      </>}
    </div>}
  </section>
}

function EventTable({ events }: { events: Awaited<ReturnType<typeof api.payment>>['events'] }) {
  if (events.length === 0) return <div className="table-state">No events recorded yet.</div>
  return <div className="table-scroll"><table><thead><tr><th scope="col">EVENT</th><th scope="col">TRANSITION</th><th scope="col">ACTOR</th><th scope="col">WHEN</th></tr></thead><tbody>
    {events.map((event) => <tr key={event.id}><td>{event.event_type}</td><td>{event.from_status ?? '—'} → {event.to_status ?? '—'}</td><td>{event.actor}</td><td>{formatDate(event.created_at)}</td></tr>)}
  </tbody></table></div>
}

function TeamView({ getToken, role }: { getToken: TokenGetter; role: MerchantRole }) {
  const manage = can(role, 'team:manage') || can(role, 'team:invite')
  const [members, setMembers] = useState<Awaited<ReturnType<typeof api.members>>['members']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ clerk_user_id: '', email: '', role: 'developer' })
  const [busy, setBusy] = useState(false)

  async function load() {
    setLoading(true)
    setError('')
    try { setMembers((await api.members(getToken)).members) } catch (loadError) { setError(errorMessage(loadError)) } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [getToken])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await api.inviteMember(getToken, form); setForm({ clerk_user_id: '', email: '', role: 'developer' }); await load() } catch (inviteError) { setError(errorMessage(inviteError)) } finally { setBusy(false) }
  }

  async function changeRole(clerkUserId: string, next: string) {
    setError('')
    try { await api.updateMemberRole(getToken, clerkUserId, next); await load() } catch (changeError) { setError(errorMessage(changeError)) }
  }

  async function remove(clerkUserId: string) {
    setError('')
    try { await api.removeMember(getToken, clerkUserId); await load() } catch (removeError) { setError(errorMessage(removeError)) }
  }

  return <section className="panel">
    <div className="panel-heading"><div><h2>Team members</h2><p>Roles are enforced on the server; this view only mirrors permissions</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    {loading ? <div className="table-state">Loading members…</div> : <div className="table-scroll"><table><thead><tr><th scope="col">MEMBER</th><th scope="col">ROLE</th><th scope="col">STATUS</th><th scope="col">JOINED</th><th scope="col" /></tr></thead><tbody>
      {members.map((member) => <tr key={member.id}>
        <td>{member.email ?? member.clerk_user_id}</td>
        <td>
          {manage && member.role !== 'owner' && member.status !== 'removed'
            ? <select className="field-input" value={member.role} onChange={(event) => void changeRole(member.clerk_user_id, event.target.value)}>
              {['admin', 'developer', 'finance', 'operations', 'analyst'].map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
            : member.role}
        </td>
        <td><span className="status-pill {member.status === 'active' ? 'succeeded' : 'pending'}">{member.status}</span></td>
        <td>{formatDate(member.created_at)}</td>
        <td>{manage && member.role !== 'owner' && member.status !== 'removed' && <button className="text-action" onClick={() => void remove(member.clerk_user_id)}>Remove</button>}</td>
      </tr>)}
    </tbody></table></div>}
    {manage && <form className="inline-form" onSubmit={(event) => void submit(event)}>
      <h3>Invite a member</h3>
      <div className="form-row">
        <input className="field-input" placeholder="Clerk user id" value={form.clerk_user_id} onChange={(event) => setForm({ ...form, clerk_user_id: event.target.value })} required />
        <input className="field-input" type="email" placeholder="Email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
        <select className="field-input" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
          {['admin', 'developer', 'finance', 'operations', 'analyst'].map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
        <button className="primary-action" disabled={busy}>{busy ? 'Inviting…' : 'Invite'}</button>
      </div>
      <small>Membership is stored server-side; the Clerk user id must match the invitee's account.</small>
    </form>}
  </section>
}

function ApiKeysView({ getToken, role }: { getToken: TokenGetter; role: MerchantRole }) {
  const manageAll = can(role, 'api_keys:manage')
  const manageTest = manageAll || can(role, 'api_keys:manage_test')
  const [keys, setKeys] = useState<Awaited<ReturnType<typeof api.apiKeys>>['keys']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ name: '', environment: 'test' as 'test' | 'live', scopes: ['payments:read', 'payments:write'] as string[] })
  const [created, setCreated] = useState<{ key: string; prefix: string; environment: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    setLoading(true)
    setError('')
    try { setKeys((await api.apiKeys(getToken)).keys) } catch (loadError) { setError(errorMessage(loadError)) } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [getToken])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await api.createApiKey(getToken, { name: form.name, environment: form.environment, scopes: form.scopes })
      setCreated(result)
      setForm({ name: '', environment: 'test', scopes: ['payments:read', 'payments:write'] })
      await load()
    } catch (createError) { setError(errorMessage(createError)) } finally { setBusy(false) }
  }

  async function revoke(keyId: string) {
    setError('')
    try { await api.revokeApiKey(getToken, keyId); await load() } catch (revokeError) { setError(errorMessage(revokeError)) }
  }

  function toggleScope(scope: string) {
    setForm((current) => ({ ...current, scopes: current.scopes.includes(scope) ? current.scopes.filter((item) => item !== scope) : [...current.scopes, scope] }))
  }

  return <section className="panel">
    <div className="panel-heading"><div><h2>API keys</h2><p>Hash-only storage — a key is shown once, at creation</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    {created && <div className="notice info-notice" role="status"><span>⚿</span><div><b>Copy your key now — it will not be shown again</b><small><code className="key-reveal">{created.key}</code></small></div><button className="retry-button" onClick={() => setCreated(null)}>Done</button></div>}
    {loading ? <div className="table-state">Loading keys…</div> : <div className="table-scroll"><table><thead><tr><th scope="col">NAME</th><th scope="col">PREFIX</th><th scope="col">ENV</th><th scope="col">SCOPES</th><th scope="col">LAST USED</th><th scope="col">STATUS</th><th scope="col" /></tr></thead><tbody>
      {keys.map((key) => <tr key={key.id}>
        <td>{key.name}</td>
        <td><code>{key.key_prefix}…</code></td>
        <td>{key.environment}</td>
        <td><small>{key.scopes.join(', ')}</small></td>
        <td>{key.last_used_at ? formatDate(key.last_used_at) : '—'}</td>
        <td><span className={`status-pill ${key.revoked_at ? 'failed' : 'succeeded'}`}>{key.revoked_at ? 'revoked' : 'active'}</span></td>
        <td>{!key.revoked_at && manageTest && <button className="text-action" onClick={() => void revoke(key.id)}>Revoke</button>}</td>
      </tr>)}
    </tbody></table></div>}
    {manageTest && <form className="inline-form" onSubmit={(event) => void submit(event)}>
      <h3>Create a key</h3>
      <div className="form-row">
        <input className="field-input" placeholder="Key name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
        <select className="field-input" value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value as 'test' | 'live' })}>
          <option value="test">test</option>
          {manageAll && <option value="live">live</option>}
        </select>
        <button className="primary-action" disabled={busy || form.scopes.length === 0}>{busy ? 'Creating…' : 'Create key'}</button>
      </div>
      <div className="scope-row">
        {['payments:read', 'payments:write', 'refunds:request', 'webhooks:manage'].map((scope) =>
          <label key={scope} className="scope-chip"><input type="checkbox" checked={form.scopes.includes(scope)} onChange={() => toggleScope(scope)} /> {scope}</label>)}
      </div>
      {!manageAll && <small>Test keys only — live keys require owner or admin.</small>}
    </form>}
  </section>
}

function RefundsView({ getToken, role, payments }: { getToken: TokenGetter; role: MerchantRole; payments: PaymentRow[] }) {
  const [refunds, setRefunds] = useState<Awaited<ReturnType<typeof api.refunds>>['refunds']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ payment_id: '', amount: '', reason: '' })
  const [busy, setBusy] = useState(false)
  const requestable = can(role, 'refunds:request')
  const approvable = can(role, 'refunds:approve')
  const executable = can(role, 'refunds:execute')
  const succeeded = payments.filter((payment) => payment.status === 'succeeded')

  async function load() {
    setLoading(true)
    setError('')
    try { setRefunds((await api.refunds(getToken)).refunds) } catch (loadError) { setError(errorMessage(loadError)) } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [getToken])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.requestRefund(getToken, { payment_id: form.payment_id, amount: Number(form.amount), reason: form.reason })
      setForm({ payment_id: '', amount: '', reason: '' })
      await load()
    } catch (requestError) { setError(errorMessage(requestError)) } finally { setBusy(false) }
  }

  async function act(kind: 'approve' | 'execute', refundId: string) {
    setError('')
    try {
      if (kind === 'approve') await api.approveRefund(getToken, refundId)
      else await api.executeRefund(getToken, refundId)
      await load()
    } catch (actionError) { setError(errorMessage(actionError)) }
  }

  return <section className="panel">
    <div className="panel-heading"><div><h2>Refunds</h2><p>Segregation of duties: requester cannot approve their own refund</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    {loading ? <div className="table-state">Loading refunds…</div> : <div className="table-scroll"><table><thead><tr><th scope="col">REFUND</th><th scope="col">PAYMENT</th><th scope="col">AMOUNT</th><th scope="col">STATUS</th><th scope="col">CREATED</th><th scope="col" /></tr></thead><tbody>
      {refunds.map((refund) => <tr key={refund.id}>
        <td><code>{refund.id.slice(0, 14)}…</code></td>
        <td><code>{refund.payment_id.slice(0, 8)}…</code></td>
        <td className="amount">{money(refund.amount, refund.currency)}</td>
        <td><span className={`status-pill ${refund.status === 'completed' ? 'succeeded' : refund.status === 'failed' ? 'failed' : 'pending'}`}>{refund.status}</span></td>
        <td>{formatDate(refund.created_at)}</td>
        <td>
          {refund.status === 'requested' && approvable && <button className="text-action" onClick={() => void act('approve', refund.id)}>Approve</button>}
          {refund.status === 'approved' && executable && <button className="text-action" onClick={() => void act('execute', refund.id)}>Execute</button>}
        </td>
      </tr>)}
    </tbody></table></div>}
    {requestable && <form className="inline-form" onSubmit={(event) => void submit(event)}>
      <h3>Request a refund</h3>
      <div className="form-row">
        <select className="field-input" value={form.payment_id} onChange={(event) => setForm({ ...form, payment_id: event.target.value })} required>
          <option value="">Select a succeeded payment…</option>
          {succeeded.map((payment) => <option key={payment.id} value={payment.id}>{payment.id.slice(0, 8)}… · {money(payment.amount, payment.currency)}</option>)}
        </select>
        <input className="field-input" type="number" min={1} placeholder="Amount (KES)" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
        <input className="field-input" placeholder="Reason" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} />
        <button className="primary-action" disabled={busy || !form.payment_id}>{busy ? 'Requesting…' : 'Request'}</button>
      </div>
    </form>}
  </section>
}

function SettlementsView({ getToken, role }: { getToken: TokenGetter; role: MerchantRole }) {
  const manageable = can(role, 'settlements:manage')
  const [settlements, setSettlements] = useState<Awaited<ReturnType<typeof api.settlements>>['settlements']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ reference: '', amount: '', notes: '', payment_ids: '' })
  const [busy, setBusy] = useState(false)

  async function load() {
    setLoading(true)
    setError('')
    try { setSettlements((await api.settlements(getToken)).settlements) } catch (loadError) { setError(errorMessage(loadError)) } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [getToken])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.reconcileSettlement(getToken, {
        reference: form.reference,
        amount: Number(form.amount),
        notes: form.notes || undefined,
        payment_ids: form.payment_ids.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean),
      })
      setForm({ reference: '', amount: '', notes: '', payment_ids: '' })
      await load()
    } catch (reconcileError) { setError(errorMessage(reconcileError)) } finally { setBusy(false) }
  }

  return <section className="panel">
    <div className="panel-heading"><div><h2>Settlements</h2><p>Reconciliation records matched against succeeded payments</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    {loading ? <div className="table-state">Loading settlements…</div> : <div className="table-scroll"><table><thead><tr><th scope="col">REFERENCE</th><th scope="col">AMOUNT</th><th scope="col">PAYMENTS</th><th scope="col">STATUS</th><th scope="col">PROCESSED</th></tr></thead><tbody>
      {settlements.map((settlement) => <tr key={settlement.id}>
        <td><code>{settlement.reference}</code></td>
        <td className="amount">{money(settlement.amount, settlement.currency)}</td>
        <td>{settlement.payment_count}</td>
        <td><span className="status-pill succeeded">{settlement.status}</span></td>
        <td>{formatDate(settlement.processed_at)}</td>
      </tr>)}
    </tbody></table></div>}
    {manageable && <form className="inline-form" onSubmit={(event) => void submit(event)}>
      <h3>Reconcile a settlement</h3>
      <div className="form-row">
        <input className="field-input" placeholder="Provider reference" value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} required />
        <input className="field-input" type="number" min={0} placeholder="Amount (KES)" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
        <input className="field-input" placeholder="Payment ids (comma separated)" value={form.payment_ids} onChange={(event) => setForm({ ...form, payment_ids: event.target.value })} />
        <button className="primary-action" disabled={busy}>{busy ? 'Reconciling…' : 'Reconcile'}</button>
      </div>
      <input className="field-input wide" placeholder="Notes (optional)" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} />
    </form>}
  </section>
}

function Metric({ title, value, change, icon, tone }: { title: string; value: string; change: string; icon: string; tone: string }) {
  return <article className="metric-card"><div className="metric-top"><span>{title}</span><span className={`metric-icon ${tone}`}>{icon}</span></div><div className="metric-value">{value}</div><div className="metric-foot"><span className={`metric-symbol ${tone}`}>●</span>{change}</div></article>
}

function TransactionTable({ payments, loading, onSelect }: { payments: PaymentRow[]; loading: boolean; onSelect?: (id: string) => void }) {
  if (loading) return <div className="table-state">Loading records from Melyqra…</div>
  if (payments.length === 0) return <div className="table-state">No transactions to display.</div>
  return <div className="table-scroll"><table><thead><tr><th scope="col">PAYMENT</th><th scope="col">REFERENCE</th><th scope="col">DATE</th><th scope="col">AMOUNT</th><th scope="col">STATUS</th></tr></thead><tbody>{payments.map((payment) => <tr key={payment.id} className={onSelect ? 'row-link' : ''} onClick={onSelect ? () => onSelect(payment.id) : undefined}><td><span className="payment-symbol" aria-hidden="true">M</span><span className="payment-id">{payment.id}</span></td><td>{payment.merchant_reference || '—'}</td><td>{formatDate(payment.created_at)}</td><td className="amount">{money(payment.amount, payment.currency)}</td><td><span className={`status-pill ${payment.status}`}><i aria-hidden="true" />{payment.status}</span></td></tr>)}</tbody></table></div>
}

function InitialSetup() {
  return <div className="setup-screen"><div className="setup-card"><span className="brand-accent setup-accent" aria-hidden="true" /><p className="eyebrow">{import.meta.env.DEV ? 'INITIAL SETUP' : 'MELYQRA MERCHANT PORTAL'}</p><h1>{import.meta.env.DEV ? 'Connect your Melyqra workspace' : 'Merchant access is being prepared'}</h1><p>{import.meta.env.DEV ? <>Add the Clerk publishable key and the Melyqra Supabase URL to <code>.env.local</code>. No service-role key belongs in the browser.</> : 'Secure merchant sign-in is not configured yet. This preview does not process payments.'}</p>{import.meta.env.DEV && <div className="setup-steps"><span>01</span> Configure Clerk as a Supabase third-party auth provider<span>02</span> Add the member to merchant_memberships keyed by the Clerk user id<span>03</span> Sign in to load data through verified Edge Functions</div>}</div></div>
}

function AuthGate() {
  return <Show when="signed-out"><div className="setup-screen"><div className="setup-card"><span className="brand-accent setup-accent" aria-hidden="true" /><p className="eyebrow">MELYQRA MERCHANT PORTAL</p><h1>Payments, with clarity.</h1><p>Sign in to your secure merchant workspace.</p><div className="auth-actions"><SignInButton mode="modal">Sign in</SignInButton><SignUpButton mode="modal">Create account</SignUpButton></div><small className="auth-caption">Authentication is managed securely by Clerk.</small></div></div></Show>
}

function SignedInWorkspace() {
  const { userId, orgId } = useAuth()
  return <AuthenticatedDashboard key={`${userId ?? 'user'}:${orgId ?? 'merchant'}`} />
}

export default function App() {
  if (!clerkKey || !supabaseUrl) return <InitialSetup />
  return <><Show when="signed-in"><SignedInWorkspace /></Show><AuthGate /></>
}
