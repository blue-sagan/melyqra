import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAuth } from './lib/auth'
import { authConfigured, getAccessToken, supabase } from './lib/supabase'
import { Link, navigate, safeNext, useLocation } from './lib/router'
import { BrandLockup, BrandLogo } from './lib/brand'
import { Icon, type IconName } from './lib/icons'
import { LandingPage } from './pages/Landing'
import { AuthCallbackPage, ForgotPasswordPage, ResetPasswordPage, SignInPage, SignUpPage } from './pages/AuthPages'
import { AccountDeletedPage, NotFoundPage, PrivacyPage, SupportPage, TermsPage } from './pages/InfoPages'
import { track, trackPageView } from './lib/telemetry'
import { usePageMeta } from './lib/page-meta'
import './pages/site.css'
import { can } from '../supabase/functions/_shared/merchant-permissions.mjs'
import './App.css'
import { api, ApiError, type AccountPreview, type DarajaCheckReport, type Destination } from './api'
import { errorMessage, formatDate, money } from './lib/format'
import { buildDailyActivity, type DailyPaymentActivity } from './lib/dashboard-metrics.mjs'
import { buildActivationChecklist } from './lib/activation-checklist.mjs'
import { DarajaConnectionPanel, PaymentTracker, SANDBOX_TEST_PHONE, TestPaymentView } from './pages/DarajaTools'

// Kept in sync with supabase/functions/_shared/merchant-permissions.mjs;
// the server always enforces the authoritative matrix.
type MerchantRole = 'owner' | 'admin' | 'developer' | 'finance' | 'operations' | 'analyst'

type TokenGetter = () => Promise<string | null>
type View = 'overview' | 'transactions' | 'test-payment' | 'team' | 'api-keys' | 'refunds' | 'settlements' | 'webhooks' | 'settings'

interface PaymentRow {
  id: string
  merchant_reference: string | null
  amount: number
  currency: string
  status: string
  created_at: string
  phone?: string
  account_reference?: string
  description?: string | null
}

function AuthenticatedDashboard({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  usePageMeta({ title: 'Dashboard', index: false })
  const getToken = useMemo<TokenGetter>(() => getAccessToken, [])
  const [view, setViewState] = useState<View>('overview')
  const [moreOpen, setMoreOpen] = useState(false)
  const setView = useCallback((next: View) => { setViewState(next); setMoreOpen(false); window.scrollTo({ top: 0 }) }, [])
  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [role, setRole] = useState<MerchantRole>('analyst')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [needsOnboarding, setNeedsOnboarding] = useState(false)
  const [connectionReport, setConnectionReport] = useState<DarajaCheckReport | null>(null)
  const [connectionPanelRevision, setConnectionPanelRevision] = useState(0)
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
        setNeedsOnboarding(false)
      } catch (loadError) {
        if (!live) return
        if (loadError instanceof ApiError && loadError.code === 'no_membership') setNeedsOnboarding(true)
        else if (loadError instanceof ApiError && loadError.status === 401) onSignOut()
        else setError(errorMessage(loadError))
      } finally {
        if (live) setLoading(false)
      }
    }
    void load()
    return () => { live = false }
  }, [getToken, refreshId, onSignOut])

  const successful = payments.filter((payment) => payment.status === 'succeeded')
  const failed = payments.filter((payment) => payment.status === 'failed')
  const pending = payments.filter((payment) => ['created', 'pending'].includes(payment.status))
  const paidVolume = successful.reduce((sum, payment) => sum + payment.amount, 0)
  const activity = buildDailyActivity(payments)
  const sandboxVerified = connectionReport?.ok === true && connectionReport?.environment === 'sandbox'
  const sandboxPaymentCompleted = sandboxVerified && payments.some((payment) => payment.status === 'succeeded' && payment.phone === SANDBOX_TEST_PHONE && payment.description === 'Dashboard test')

  const views: { id: View; label: string; icon: IconName; visible: boolean; count?: number }[] = [
    { id: 'overview', label: 'Home', icon: 'overview', visible: true },
    { id: 'transactions', label: 'Payments', icon: 'transactions', visible: true, count: payments.length },
    { id: 'test-payment', label: 'Test payment', icon: 'phone', visible: can(role, 'payments:write') },
    { id: 'refunds', label: 'Refunds', icon: 'refunds', visible: can(role, 'refunds:request') || can(role, 'refunds:approve') || can(role, 'refunds:execute') },
    { id: 'settlements', label: 'Settlements', icon: 'settlements', visible: can(role, 'settlements:read') },
    { id: 'webhooks', label: 'Webhooks', icon: 'webhooks', visible: can(role, 'webhooks:manage') || can(role, 'payments:read') },
    { id: 'api-keys', label: 'API keys', icon: 'api-keys', visible: can(role, 'api_keys:manage') || can(role, 'api_keys:manage_test') },
    { id: 'settings', label: 'Business settings', icon: 'settings', visible: true },
    { id: 'team', label: 'Team', icon: 'team', visible: can(role, 'team:read') },
  ]

  const visibleViews = views.filter((item) => item.visible)
  const navGroups: { label: string; ids: View[] }[] = [
    { label: 'EVERYDAY', ids: ['overview', 'transactions', 'test-payment'] },
    { label: 'BUSINESS', ids: ['refunds', 'settlements', 'team', 'settings'] },
    { label: 'DEVELOPER TOOLS', ids: ['api-keys', 'webhooks'] },
  ]

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="/app" aria-label="Melyqra Pay dashboard"><BrandLockup tone="onDark" tagline /></a>
      <div className="workspace-label">WORKSPACE</div>
      <div className="merchant-switch"><span className="merchant-avatar">{role.slice(0, 1).toUpperCase()}</span><span><b>{role} workspace</b><small>Server-verified membership</small></span></div>
      {navGroups.map((group) => {
        const items = group.ids.map((id) => visibleViews.find((item) => item.id === id)).filter((item): item is typeof visibleViews[number] => Boolean(item))
        if (!items.length) return null
        return <div className="nav-group" key={group.label}>
          <div className="nav-label nav-group-label">{group.label}</div>
          {items.map((item) =>
            <button key={item.id} className={`nav-item ${view === item.id ? 'active' : ''}`} onClick={() => setView(item.id)}>
              <span className="nav-icon"><Icon name={item.icon} /></span> {item.label}{item.count !== undefined && <span className="nav-count">{item.count}</span>}
            </button>)}
        </div>
      })}
      <div className="sidebar-footer"><span className="secure-dot" /><span><b>Your account is protected</b><small>Secure access for your team</small></span></div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>{views.find((item) => item.id === view)?.label ?? view}</b></div><div className="top-actions"><span className="environment"><i /> {role.toUpperCase()}</span><div className="divider" /><div className="account-menu"><span className="account-email" title={email}>{email}</span><button className="signout-button" onClick={onSignOut}>Sign out</button></div></div></header>
      <div className="content">
        <div className="welcome-row"><div><div className="eyebrow">MELYQRA MERCHANT WORKSPACE <span className="live-label"><i /> VERIFIED SESSION</span></div><h1>{views.find((item) => item.id === view)?.label ?? 'Overview'}</h1><p className="subtitle">Your payments and business activity, all in one place.</p></div><div className="range-select" aria-label="Record coverage">Latest 200 records</div></div>

        {error && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><b>Request failed</b><small>{error}</small></div><button className="retry-button" onClick={() => setRefreshId((current) => current + 1)}>Refresh</button></div>}

        {needsOnboarding && <><OnboardingScreen getToken={getToken} onDone={() => setRefreshId((current) => current + 1)} /><AccountPanel getToken={getToken} /></>}

        {!needsOnboarding && view === 'overview' && <>
          {can(role, 'destinations:manage') && <MerchantActivationChecklist getToken={getToken} connectionReport={connectionReport} sandboxPaymentCompleted={sandboxPaymentCompleted} onGoToSettings={() => setView('settings')} onGoToSandboxTest={() => setView('test-payment')} />}
          <section className="metrics-grid" aria-label="Payment metrics">
            <Metric title="PAYMENT VOLUME" value={loading ? '—' : money(paidVolume)} change="Successful total in loaded records" icon="trend" tone="gold" />
            <Metric title="SUCCESSFUL PAYMENTS" value={loading ? '—' : successful.length.toLocaleString('en-KE')} change="In the latest 200 visible records" icon="check" tone="green" />
            <Metric title="PENDING PAYMENTS" value={loading ? '—' : pending.length.toLocaleString('en-KE')} change="In the latest 200 visible records" icon="clock" tone="amber" />
            <Metric title="FAILED PAYMENTS" value={loading ? '—' : failed.length.toLocaleString('en-KE')} change="In the latest 200 visible records" icon="x" tone="red" />
          </section>
          <PaymentActivityChart activity={activity} recordCount={payments.length} loading={loading} />
          <section className="panel transaction-panel"><div className="panel-heading"><div><h2>Recent transactions</h2><p>Latest payment activity from your account</p></div><button className="text-action" onClick={() => setView('transactions')}>View records <span>→</span></button></div><TransactionTable payments={payments.slice(0, 6)} loading={loading} /></section>
          <section className="trust-row"><span className="lock" aria-hidden="true">◈</span><span>Payment status is checked before it is confirmed</span><span className="trust-divider" aria-hidden="true">·</span><span>Your team has the right access</span>{!loading && !error && <span className="trust-status"><i /> Connected to Melyqra Pay</span>}</section>
        </>}
        {view === 'transactions' && !needsOnboarding && <TransactionsView payments={payments} loading={loading} onRefresh={() => setRefreshId((current) => current + 1)} getToken={getToken} role={role} />}
        {view === 'test-payment' && !needsOnboarding && <TestPaymentView getToken={getToken} connectionReport={connectionReport} canVerifyEnvironment={can(role, 'destinations:manage')} onGoToSettings={() => setView('settings')} onPaymentFinished={() => setRefreshId((current) => current + 1)} />}
        {view === 'team' && !needsOnboarding && <TeamView getToken={getToken} role={role} />}
        {view === 'api-keys' && !needsOnboarding && <ApiKeysView getToken={getToken} role={role} />}
        {view === 'refunds' && !needsOnboarding && <RefundsView getToken={getToken} role={role} payments={payments} />}
        {view === 'settlements' && !needsOnboarding && <SettlementsView getToken={getToken} role={role} />}
        {view === 'webhooks' && !needsOnboarding && <WebhooksView getToken={getToken} role={role} />}
        {view === 'settings' && !needsOnboarding && <>{can(role, 'destinations:manage') && <DarajaConnectionPanel key={connectionPanelRevision} getToken={getToken} onReportChange={setConnectionReport} onOpenTestPayment={can(role, 'payments:write') ? () => setView('test-payment') : undefined} />}<SettingsView getToken={getToken} role={role} onDestinationsChanged={() => { setConnectionReport(null); setConnectionPanelRevision((revision) => revision + 1) }} /><AccountPanel getToken={getToken} /></>}
        <footer className="page-footer"><span>© {new Date().getFullYear()} Melyqra Pay</span><span className="page-footer-links"><Link to="/support">Support</Link><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link></span></footer>
      </div>
    </main>

    <MobileTabBar views={visibleViews} view={view} onSelect={setView} moreOpen={moreOpen} onToggleMore={() => setMoreOpen((open) => !open)} email={email} onSignOut={onSignOut} />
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

  const today = new Date().toISOString().slice(0, 10)
  const [exportFrom, setExportFrom] = useState(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10))
  const [exportTo, setExportTo] = useState(today)
  const [exportState, setExportState] = useState('')

  async function exportCsv() {
    setExportState('Preparing…')
    try {
      const { blob, truncated } = await api.exportPaymentsCsv(getToken, exportFrom, exportTo)
      const href = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = href
      link.download = `melyqra-payments-${exportFrom}-to-${exportTo}.csv`
      link.click()
      URL.revokeObjectURL(href)
      setExportState(truncated ? 'Downloaded the first 5,000 rows — narrow the range for the rest.' : 'Downloaded.')
    } catch (error) {
      setExportState(errorMessage(error))
    }
  }

  return <section className="panel transaction-panel full-transactions">
    <div className="panel-heading"><div><h2>All transactions</h2><p>Showing the latest records permitted for this merchant</p></div><button className="text-action" onClick={onRefresh}>Refresh records <span>↻</span></button></div>
    {can(role, 'reports:export') && <div className="form-row export-row">
      <label>From <input className="field-input" type="date" value={exportFrom} max={exportTo} onChange={(event) => setExportFrom(event.target.value)} /></label>
      <label>To <input className="field-input" type="date" value={exportTo} min={exportFrom} max={today} onChange={(event) => setExportTo(event.target.value)} /></label>
      <button className="retry-button" onClick={() => void exportCsv()}>Export CSV (max 31 days)</button>
      {exportState && <small role="status">{exportState}</small>}
    </div>}
    <TransactionTable payments={payments} loading={loading} onSelect={setSelected} />
    {selected && <div className="payment-detail">
      <div className="panel-heading"><div><h2>Payment {selected.slice(0, 8)}…</h2><p>Immutable event history</p></div><button className="text-action" onClick={() => setSelected(null)}>Close <span>×</span></button></div>
      {detailError && <div className="notice error-notice" role="alert"><span>!</span><div><small>{detailError}</small></div></div>}
      {detail && ['created', 'pending'].includes(detail.payment.status) && <PaymentTracker getToken={getToken} paymentId={selected} compact onDone={onRefresh} />}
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
  const manage = can(role, 'team:manage')
  const invite = can(role, 'team:invite')
  const [members, setMembers] = useState<Awaited<ReturnType<typeof api.members>>['members']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ email: '', role: 'developer' })
  const [invited, setInvited] = useState('')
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
    try { await api.inviteMember(getToken, { email: form.email.trim(), role: form.role }); setInvited(form.email.trim().toLowerCase()); setForm({ email: '', role: 'developer' }); await load() } catch (inviteError) { setError(errorMessage(inviteError)) } finally { setBusy(false) }
  }

  async function changeRole(memberId: string, next: string) {
    setError('')
    try { await api.updateMemberRole(getToken, memberId, next); await load() } catch (changeError) { setError(errorMessage(changeError)) }
  }

  async function remove(memberId: string) {
    setError('')
    try { await api.removeMember(getToken, memberId); await load() } catch (removeError) { setError(errorMessage(removeError)) }
  }

  return <section className="panel">
    <div className="panel-heading"><div><h2>Team members</h2><p>Roles are enforced on the server; this view only mirrors permissions</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    {loading ? <div className="table-state">Loading members…</div> : <div className="table-scroll"><table><thead><tr><th scope="col">MEMBER</th><th scope="col">ROLE</th><th scope="col">STATUS</th><th scope="col">JOINED</th><th scope="col" /></tr></thead><tbody>
      {members.map((member) => <tr key={member.id}>
        <td>{member.email}</td>
        <td>
          {manage && member.role !== 'owner' && member.status !== 'removed'
            ? <select className="field-input" value={member.role} onChange={(event) => void changeRole(member.id, event.target.value)}>
              {['admin', 'developer', 'finance', 'operations', 'analyst'].map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
            : member.role}
        </td>
        <td><span className={`status-pill ${member.status === 'active' ? 'succeeded' : 'pending'}`}>{member.status === 'invited' ? 'invited · awaiting sign-in' : member.status}</span></td>
        <td>{formatDate(member.created_at)}</td>
        <td>{manage && member.role !== 'owner' && member.status !== 'removed' && <button className="text-action" onClick={() => void remove(member.id)}>{member.status === 'invited' ? 'Cancel invite' : 'Remove'}</button>}</td>
      </tr>)}
    </tbody></table></div>}
    {invite && <form className="inline-form" onSubmit={(event) => void submit(event)}>
      <h3>Invite a member</h3>
      <div className="form-row">
        <input className="field-input" type="email" placeholder="Work email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
        <select className="field-input" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
          {['admin', 'developer', 'finance', 'operations', 'analyst'].map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
        <button className="primary-action" disabled={busy}>{busy ? 'Inviting…' : 'Invite'}</button>
      </div>
      {invited && <div className="notice info-notice" role="status"><span>i</span><div><b>Invitation saved for {invited}</b><small>Melyqra does not email invitations yet. Send them this link: {window.location.origin}/sign-up. They join automatically once they confirm that email address and sign in.</small></div></div>}
      <small>Invites are tied to an email address. The invitee joins after signing up or signing in with that confirmed address.</small>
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
    {created && <div className="notice info-notice" role="status"><span><Icon name="api-keys" size={16} /></span><div><b>Copy your key now — it will not be shown again</b><small><code className="key-reveal">{created.key}</code></small></div><button className="retry-button" onClick={() => setCreated(null)}>Done</button></div>}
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

function OnboardingScreen({ getToken, onDone }: { getToken: TokenGetter; onDone: () => void }) {
  const [name, setName] = useState('')
  const [webhookUrl, setWebhookUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.createMerchant(getToken, { name: name.trim(), webhook_url: webhookUrl.trim() || undefined })
      track('workspace_created')
      onDone()
    } catch (createError) {
      setError(errorMessage(createError))
    } finally {
      setBusy(false)
    }
  }

  return <section className="panel onboarding-panel">
    <div className="panel-heading">
      <div>
        <p className="eyebrow">GET STARTED</p>
        <h2>Set up your business</h2>
        <p>Start with your business name. You can connect payment details and finish the rest later.</p>
        <p>Already invited to a team? Ask the owner to invite this email address, then refresh.</p>
      </div>
    </div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    <form className="inline-form onboarding-form" onSubmit={(event) => void submit(event)}>
      <label className="onboarding-business-field">
        <span>Business name</span>
        <input className="field-input" placeholder="e.g. Acme Stores" value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={80} />
      </label>
      <details className="onboarding-advanced">
        <summary>Advanced setup (optional)</summary>
        <div className="onboarding-advanced-body">
          <label htmlFor="onboarding-webhook-url">Webhook URL</label>
          <input id="onboarding-webhook-url" className="field-input" placeholder="https://your-system.example.com/webhook" value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} />
          <small>Only add this if your own software needs payment updates. You can set it up later under Developer tools → Webhooks.</small>
        </div>
      </details>
      <div className="onboarding-actions">
        <button className="primary-action" disabled={busy}>{busy ? 'Setting up…' : 'Continue'}</button>
        <small>You can add M-Pesa payment details in Business settings. Payments stay off until your provider details are configured.</small>
      </div>
    </form>
  </section>
}

function WebhooksView({ getToken, role }: { getToken: TokenGetter; role: MerchantRole }) {
  const manageable = can(role, 'webhooks:manage')
  const [deliveries, setDeliveries] = useState<Awaited<ReturnType<typeof api.deliveries>> | null>(null)
  const [url, setUrl] = useState('')
  const [rotated, setRotated] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    setError('')
    try {
      if (manageable) {
        const configData = await api.webhookConfig(getToken)
        setUrl(configData.webhook_url ?? '')
      }
      setDeliveries(await api.deliveries(getToken))
    } catch (loadError) { setError(errorMessage(loadError)) }
  }
  useEffect(() => { void load() }, [getToken])

  async function saveUrl(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await api.setWebhookConfig(getToken, url.trim()); await load() } catch (saveError) { setError(errorMessage(saveError)) } finally { setBusy(false) }
  }

  async function rotate() {
    setBusy(true)
    setError('')
    try {
      const result = await api.rotateWebhookSecret(getToken)
      setRotated(result.secret)
      await load()
    } catch (rotateError) { setError(errorMessage(rotateError)) } finally { setBusy(false) }
  }

  return <section className="panel">
    <div className="panel-heading"><div><h2>Webhooks</h2><p>Signed HMAC-SHA256 deliveries with automatic retries and backoff</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
    {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
    {rotated && <div className="notice info-notice" role="status"><span><Icon name="api-keys" size={16} /></span><div><b>Copy your new signing secret now — it will not be shown again</b><small><code className="key-reveal">{rotated}</code></small></div><button className="retry-button" onClick={() => setRotated('')}>Done</button></div>}
    {manageable && <form className="inline-form" onSubmit={(event) => void saveUrl(event)}>
      <h3>Delivery URL</h3>
      <div className="form-row">
        <input className="field-input wide" placeholder="https://your-server.example.com/melyqra/webhook" value={url} onChange={(event) => setUrl(event.target.value)} />
        <button className="primary-action" disabled={busy}>{busy ? 'Saving…' : 'Save URL'}</button>
        <button type="button" className="retry-button" onClick={() => void rotate()} disabled={busy}>Rotate signing secret</button>
      </div>
      <small>URL is validated for HTTPS and resolved with DNS-over-HTTPS at delivery time; private addresses are rejected (SSRF protection).</small>
    </form>}
    {deliveries && <div className="table-scroll">
      <table><thead><tr><th scope="col">EVENT</th><th scope="col">PAYMENT</th><th scope="col">STATUS</th><th scope="col">ATTEMPTS</th><th scope="col">LAST CODE</th><th scope="col">UPDATED</th></tr></thead><tbody>
        {deliveries.deliveries.map((row) => <tr key={row.id}>
          <td>{row.event_type}</td>
          <td><code>{row.payment_id ? row.payment_id.slice(0, 8) + '…' : '—'}</code></td>
          <td><span className={`status-pill ${row.status === 'delivered' ? 'succeeded' : row.status === 'failed' ? 'failed' : 'pending'}`}>{row.status}</span></td>
          <td>{row.attempts}/{row.max_attempts}</td>
          <td>{row.last_status_code ?? row.last_error ?? '—'}</td>
          <td>{formatDate(row.updated_at)}</td>
        </tr>)}
        {deliveries.deliveries.length === 0 && <tr><td colSpan={6}><div className="table-state">No webhook deliveries yet.</div></td></tr>}
      </tbody></table>
      <p className="subtitle">Pending {deliveries.summary.pending} · Delivered {deliveries.summary.delivered} · Failed {deliveries.summary.failed}</p>
    </div>}
  </section>
}

function SettingsView({ getToken, role, onDestinationsChanged }: { getToken: TokenGetter; role: MerchantRole; onDestinationsChanged: () => void }) {
  const canManageDestinations = can(role, 'destinations:manage')
  const canReadAudit = can(role, 'audit:read')
  const [destinations, setDestinations] = useState<Awaited<ReturnType<typeof api.destinations>>['destinations']>([])
  const [events, setEvents] = useState<Awaited<ReturnType<typeof api.audit>>['events']>([])
  const [form, setForm] = useState({ type: 'paybill' as 'paybill' | 'buygoods', shortcode: '', passkey: '', account_reference: '' })
  const [error, setError] = useState('')
  const [savedMessage, setSavedMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    setError('')
    try {
      setDestinations((await api.destinations(getToken)).destinations)
      if (canReadAudit) setEvents((await api.audit(getToken)).events)
    } catch (loadError) { setError(errorMessage(loadError)) }
  }
  useEffect(() => { void load() }, [getToken])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setSavedMessage('')
    try {
      await api.createDestination(getToken, {
        type: form.type,
        shortcode: form.shortcode,
        passkey: form.passkey,
        account_reference: form.account_reference.trim() || undefined,
      })
      onDestinationsChanged()
      setForm({ type: 'paybill', shortcode: '', passkey: '', account_reference: '' })
      setSavedMessage('Destination added successfully. The passkey was encrypted and will not be shown again.')
      await load()
    } catch (createError) { setError(errorMessage(createError)) } finally { setBusy(false) }
  }

  return <>
    <section className="panel destination-panel">
      <div className="panel-heading"><div><h2>Connect a collection number</h2><p>Add your Safaricom Paybill or Buy Goods (Till) number for M-Pesa STK Push collections.</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
      <div className="destination-guide">
        <ol>
          <li><b>Choose the number type.</b><span>Select Paybill or Buy Goods (Till), matching the number you are registering.</span></li>
          <li><b>Enter the shortcode and STK Push passkey.</b><span>Use the passkey from your Safaricom Daraja STK Push setup. The passkey is encrypted before storage and is never displayed again.</span></li>
          <li><b>Test the connection.</b><span>Run the M-Pesa connection check above, then send a sandbox test payment before using live payments.</span></li>
        </ol>
        <p className="destination-security-note">Do not enter your consumer key or consumer secret in this form. This form only stores the collection shortcode and its STK Push passkey.</p>
      </div>
      {error && <div className="notice error-notice" role="alert"><span>!</span><div><small>{error}</small></div></div>}
      {savedMessage && <div className="notice info-notice destination-saved" role="status"><span>✓</span><div><b>Destination added successfully</b><small>The passkey was encrypted and will not be shown again.</small></div></div>}
      <div className="destination-list-heading"><h3>Configured collection numbers</h3><span>{destinations.length} saved</span></div>
      <div className="table-scroll"><table><thead><tr><th scope="col">ID</th><th scope="col">TYPE</th><th scope="col">SHORTCODE</th><th scope="col">STATUS</th><th scope="col">CREATED</th></tr></thead><tbody>
        {destinations.map((destination) => <tr key={destination.id}>
          <td><code>{destination.id.slice(0, 16)}…</code></td>
          <td>{destination.type}</td>
          <td>{destination.shortcode}</td>
          <td><span className={`status-pill ${destination.status === 'active' ? 'succeeded' : 'pending'}`}>{destination.status}</span></td>
          <td>{formatDate(destination.created_at)}</td>
        </tr>)}
        {destinations.length === 0 && <tr><td colSpan={5}><div className="table-state">No collection numbers have been added yet.</div></td></tr>}
      </tbody></table></div>
      {canManageDestinations && <form className="inline-form destination-form" onSubmit={(event) => void submit(event)}>
        <h3>Add a collection number</h3>
        <div className="destination-form-grid">
          <label className="destination-field">Number type
            <select className="field-input" value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value as 'paybill' | 'buygoods' })}>
              <option value="paybill">Paybill</option>
              <option value="buygoods">Buy Goods (Till)</option>
            </select>
          </label>
          <label className="destination-field">Shortcode
            <input className="field-input" inputMode="numeric" autoComplete="off" placeholder="Digits from your Paybill or Till" value={form.shortcode} onChange={(event) => setForm({ ...form, shortcode: event.target.value })} required minLength={4} maxLength={12} pattern="[0-9]{4,12}" />
            <small>Use the Safaricom collection number, not your phone number.</small>
          </label>
          <label className="destination-field">STK Push passkey
            <input className="field-input" type="password" autoComplete="new-password" placeholder="Paste your STK Push passkey" value={form.passkey} onChange={(event) => setForm({ ...form, passkey: event.target.value })} required minLength={8} maxLength={64} />
            <small>Passkey from your Safaricom Daraja STK Push setup. It is encrypted before storage.</small>
          </label>
          <label className="destination-field">Account reference <span>(optional)</span>
            <input className="field-input" placeholder="e.g. INVOICE" value={form.account_reference} onChange={(event) => setForm({ ...form, account_reference: event.target.value })} maxLength={12} />
            <small>Optional default Paybill reference. Leave blank to use the reference provided with each payment.</small>
          </label>
        </div>
        <div className="destination-form-footer">
          <small>Your passkey is stored encrypted and cannot be viewed again after saving.</small>
          <button className="primary-action" disabled={busy}>{busy ? 'Adding…' : 'Add collection number'}</button>
        </div>
      </form>}
    </section>
    {canReadAudit && <section className="panel">
      <div className="panel-heading"><div><h2>Audit trail</h2><p>Append-only record of privileged actions</p></div><button className="text-action" onClick={() => void load()}>Refresh <span>↻</span></button></div>
      <div className="table-scroll"><table><thead><tr><th scope="col">ACTION</th><th scope="col">ACTOR</th><th scope="col">DETAIL</th><th scope="col">WHEN</th></tr></thead><tbody>
        {events.map((event) => <tr key={event.id}>
          <td>{event.action}</td>
          <td><code>{event.actor.slice(0, 16)}…</code></td>
          <td><small>{JSON.stringify(event.detail).slice(0, 80)}</small></td>
          <td>{formatDate(event.created_at)}</td>
        </tr>)}
        {events.length === 0 && <tr><td colSpan={4}><div className="table-state">No audit events yet.</div></td></tr>}
      </tbody></table></div>
    </section>}
  </>
}



function MerchantActivationChecklist({ getToken, connectionReport, sandboxPaymentCompleted, onGoToSettings, onGoToSandboxTest }: {
  getToken: TokenGetter
  connectionReport: Pick<DarajaCheckReport, 'ok' | 'environment'> | null
  sandboxPaymentCompleted: boolean
  onGoToSettings: () => void
  onGoToSandboxTest: () => void
}) {
  const [destinations, setDestinations] = useState<Destination[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadId, setReloadId] = useState(0)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    api.destinations(getToken)
      .then(({ destinations: list }) => { if (live) setDestinations(list) })
      .catch((loadError) => { if (live) { setDestinations(null); setError(errorMessage(loadError)) } })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [getToken, reloadId])

  const activeDestinations = destinations?.filter((destination) => destination.status === 'active').length ?? 0
  const steps = buildActivationChecklist({
    destinationCount: activeDestinations,
    connectionReport,
    sandboxPaymentCompleted,
  })
  const completedSteps = steps.filter((step) => step.id !== 'live' && step.state === 'complete').length
  const stateLabels = { complete: 'Complete', action: 'Next step', waiting: 'Waiting', blocked: 'Blocked' }

  return <section className="panel activation-panel" aria-labelledby="activation-title">
    <div className="panel-heading">
      <div>
        <p className="eyebrow">GET READY TO COLLECT</p>
        <h2 id="activation-title">Your M-Pesa setup</h2>
        <p>Follow these steps to verify your collection setup safely.</p>
      </div>
      <div className="activation-progress"><b>{completedSteps} of 4</b><small>setup steps complete</small></div>
    </div>
    {loading && <p className="activation-loading" role="status">Checking your collection numbers…</p>}
    {error && <div className="notice error-notice activation-error" role="alert"><span>!</span><div><small>{error}</small></div><button className="retry-button" onClick={() => setReloadId((id) => id + 1)}>Retry</button></div>}
    {!loading && !error && <ol className="activation-list">
      {steps.map((step, index) => (
        <li className={`activation-step ${step.state}`} key={step.id}>
          <span className="activation-marker" aria-hidden="true">{step.state === 'complete' ? '✓' : step.state === 'blocked' ? '!' : index + 1}</span>
          <div className="activation-copy">
            <div className="activation-step-title"><b>{step.title}</b><span className={`activation-state ${step.state}`}>{stateLabels[step.state]}</span></div>
            <small>{step.detail}</small>
          </div>
          {step.state === 'action' && step.id === 'destination' && <button className="retry-button activation-action" onClick={onGoToSettings}>Add collection number</button>}
          {step.state === 'action' && step.id === 'connection' && <button className="retry-button activation-action" onClick={onGoToSettings}>Verify connection</button>}
          {step.state === 'action' && step.id === 'sandbox' && <button className="primary-action activation-action" onClick={onGoToSandboxTest}>Start sandbox test</button>}
        </li>
      ))}
    </ol>}
    <p className="activation-live-note">Live payments are currently disabled by Melyqra. Completing sandbox verification does not enable live payments.</p>
  </section>
}

function PaymentActivityChart({ activity, recordCount, loading }: { activity: DailyPaymentActivity[]; recordCount: number; loading: boolean }) {
  const peak = Math.max(0, ...activity.map((day) => day.successfulAmount))
  const total = activity.reduce((sum, day) => sum + day.successfulAmount, 0)
  const hasPayments = activity.some((day) => day.count > 0)
  const dateLabel = new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' })

  return <section className="panel activity-panel" aria-labelledby="activity-title">
    <div className="panel-heading">
      <div><h2 id="activity-title">Payment activity</h2><p>Successful collection volume over the last 14 days</p></div>
      <div className="activity-total"><b>{money(total)}</b><small>Successful payment volume</small></div>
    </div>
    <div className="activity-bars" role="list" aria-label="Daily payment activity for the last 14 days">
      {activity.map((day) => {
        const label = dateLabel.format(new Date(`${day.date}T00:00:00.000Z`))
        const height = peak > 0 ? Math.max(day.successfulAmount > 0 ? 5 : 0, (day.successfulAmount / peak) * 100) : 0
        return <div className="activity-day" role="listitem" key={day.date} aria-label={`${label}: ${day.count} payments, ${money(day.successfulAmount)} successful volume`}>
          <div className="activity-track" aria-hidden="true"><span style={{ height: `${height}%` }} /></div>
          <small className="activity-date">{label}</small>
          <small className="activity-count">{day.count} {day.count === 1 ? 'payment' : 'payments'}</small>
        </div>
      })}
    </div>
    {loading ? <p className="activity-empty">Loading recent activity…</p> : !hasPayments && <p className="activity-empty">No payment activity in this 14-day window yet.</p>}
    <p className="activity-footnote">Based on latest {recordCount} records returned by the dashboard. Only verified successful payments contribute to volume.</p>
  </section>
}

function Metric({ title, value, change, icon, tone }: { title: string; value: string; change: string; icon: IconName; tone: string }) {
  return <article className="metric-card"><div className="metric-top"><span>{title}</span><span className={`metric-icon ${tone}`}><Icon name={icon} size={16} /></span></div><div className="metric-value">{value}</div><div className="metric-foot">{change}</div></article>
}

/** Phone navigation: four primary destinations plus a "More" sheet. Hidden above 700px. */
function MobileTabBar({ views, view, onSelect, moreOpen, onToggleMore, email, onSignOut }: {
  views: { id: View; label: string; icon: IconName }[]; view: View; onSelect: (view: View) => void
  moreOpen: boolean; onToggleMore: () => void; email: string; onSignOut: () => void
}) {
  const primaryOrder: View[] = ['overview', 'transactions', 'test-payment']
  const primary = primaryOrder.map((id) => views.find((item) => item.id === id)).filter((item): item is typeof views[number] => Boolean(item)).slice(0, 4)
  const rest = views.filter((item) => !primary.includes(item))
  const moreActive = rest.some((item) => item.id === view)
  useEffect(() => {
    if (!moreOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onToggleMore() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moreOpen, onToggleMore])
  return <>
    {moreOpen && <div className="mobile-sheet-backdrop" onClick={onToggleMore} />}
    {moreOpen && <div className="mobile-sheet" role="dialog" aria-modal="true" aria-label="More">
      <div className="mobile-sheet-head"><b>More</b><button type="button" className="mobile-sheet-close" onClick={onToggleMore} aria-label="Close"><Icon name="close" /></button></div>
      {rest.map((item) => <button type="button" key={item.id} className={`mobile-sheet-item ${view === item.id ? 'active' : ''}`} onClick={() => onSelect(item.id)}><Icon name={item.icon} size={20} />{item.label}</button>)}
      <div className="mobile-sheet-account"><span title={email}>{email}</span><button type="button" className="signout-button" onClick={onSignOut}>Sign out</button></div>
    </div>}
    <nav className="mobile-tabbar" aria-label="Dashboard">
      {primary.map((item) => <button type="button" key={item.id} className={view === item.id ? 'active' : ''} aria-current={view === item.id ? 'page' : undefined} onClick={() => onSelect(item.id)}><Icon name={item.icon} size={22} /><span>{item.label}</span></button>)}
      {rest.length > 0 && <button type="button" className={moreActive || moreOpen ? 'active' : ''} aria-expanded={moreOpen} onClick={onToggleMore}><Icon name="more" size={22} /><span>More</span></button>}
    </nav>
  </>
}

function TransactionTable({ payments, loading, onSelect }: { payments: PaymentRow[]; loading: boolean; onSelect?: (id: string) => void }) {
  if (loading) return <div className="table-state">Loading records from Melyqra…</div>
  if (payments.length === 0) return <div className="table-state">No transactions to display.</div>
  return <div className="table-scroll"><table className="payments-table"><thead><tr><th scope="col">PAYMENT</th><th scope="col">REFERENCE</th><th scope="col">DATE</th><th scope="col">AMOUNT</th><th scope="col">STATUS</th></tr></thead><tbody>{payments.map((payment) => <tr key={payment.id} className={onSelect ? 'row-link' : ''} onClick={onSelect ? () => onSelect(payment.id) : undefined}><td className="cell-id" data-label="Payment"><span className="payment-symbol" aria-hidden="true">M</span><span className="payment-id">{payment.id}</span></td><td className="cell-ref" data-label="Reference">{payment.merchant_reference || '—'}</td><td className="cell-date" data-label="Date">{formatDate(payment.created_at)}</td><td className="amount cell-amount" data-label="Amount">{money(payment.amount, payment.currency)}</td><td className="cell-status" data-label="Status"><span className={`status-pill ${payment.status}`}><i aria-hidden="true" />{payment.status}</span></td></tr>)}</tbody></table></div>
}

function InitialSetup() {
  return <div className="setup-screen"><div className="setup-card"><BrandLogo className="setup-logo" width={96} /><p className="eyebrow">{import.meta.env.DEV ? 'INITIAL SETUP' : 'MELYQRA PAY MERCHANT PORTAL'}</p><h1>{import.meta.env.DEV ? 'Connect your Melyqra workspace' : 'Merchant access is being prepared'}</h1><p>{import.meta.env.DEV ? <>Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to <code>.env.local</code>. No service-role key belongs in the browser.</> : 'Secure merchant sign-in is not configured yet. This preview does not process payments.'}</p>{import.meta.env.DEV && <div className="setup-steps"><span>01</span> Copy the publishable key from Supabase → Project Settings → API Keys<span>02</span> Add your local URL to Auth → URL Configuration → Redirect URLs<span>03</span> Sign up, confirm your email and create a workspace</div>}</div></div>
}

function FullPageStatus({ title }: { title: string }) {
  return <div className="setup-screen"><div className="setup-card"><BrandLogo className="setup-logo" width={96} /><p className="eyebrow">MELYQRA PAY MERCHANT PORTAL</p><h1>{title}</h1></div></div>
}

const DELETE_OUTCOME: Record<AccountPreview['outcome'], string> = {
  none: 'Your login and sessions will be removed. You are not a member of any workspace.',
  leave: 'Your login and your access to this workspace will be removed. The workspace and its other members are not affected.',
  close: 'You are the only member of this workspace and it has payment history. The workspace will be closed: API keys revoked, Daraja passkeys and webhook secrets erased, and no new payments accepted. Payment records are kept for at least five years, as Kenyan tax law requires.',
  delete: 'You are the only member of this workspace and it has no payments, so the workspace, its API keys and settings will be deleted completely.',
  blocked: 'You are the only owner of a workspace that has other members. Make another member an owner, or remove them under Team, before deleting your account.',
}

function AccountPanel({ getToken }: { getToken: TokenGetter }) {
  const { signOut } = useAuth()
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<AccountPreview | null>(null)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function begin() {
    setOpen(true)
    setError('')
    try { setPreview(await api.accountPreview(getToken)) } catch (loadError) { setError(errorMessage(loadError)) }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!preview) return
    setBusy(true)
    setError('')
    try {
      await api.deleteAccount(getToken, confirm)
      track('account_deleted')
      await signOut().catch(() => {})
      navigate('/account-deleted', { replace: true })
    } catch (deleteError) {
      if (deleteError instanceof ApiError && deleteError.code === 'workspace_has_members') setError(DELETE_OUTCOME.blocked)
      else if (deleteError instanceof ApiError && deleteError.code === 'confirmation_mismatch') setError('Type the email address of this account exactly to confirm.')
      else setError(errorMessage(deleteError))
      setBusy(false)
    }
  }

  const matches = preview !== null && confirm.trim().toLowerCase() === preview.email.toLowerCase()
  return <section className="panel danger-panel" aria-labelledby="delete-account-title">
    <div className="panel-heading"><div><h2 id="delete-account-title">Delete account</h2><p>Permanently remove your Melyqra Pay login. This cannot be undone.</p></div></div>
    {!open && <div className="danger-body"><button className="danger-action" onClick={() => void begin()}>Delete my account…</button></div>}
    {open && <div className="danger-body">
      {!preview && !error && <p>Checking what will be removed…</p>}
      {preview && <>
        {preview.workspace && <p><b>Workspace:</b> {preview.workspace} ({preview.role})</p>}
        <p className={`danger-outcome ${preview.outcome === 'blocked' ? 'is-blocked' : ''}`}>{DELETE_OUTCOME[preview.outcome]}</p>
        {preview.outcome !== 'blocked' && <form className="danger-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="delete-confirm">To confirm, type your email address <b>{preview.email}</b></label>
          <input id="delete-confirm" className="field-input" type="email" autoComplete="off" spellCheck={false} value={confirm} onChange={(event) => setConfirm(event.target.value)} />
          <div className="danger-buttons">
            <button type="submit" className="danger-action solid" disabled={!matches || busy}>{busy ? 'Deleting…' : 'Permanently delete account'}</button>
            <button type="button" className="text-action" onClick={() => { setOpen(false); setConfirm(''); setError('') }}>Cancel</button>
          </div>
        </form>}
        {preview.outcome === 'blocked' && <button type="button" className="text-action" onClick={() => setOpen(false)}>Close</button>}
      </>}
      {error && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><small>{error}</small></div></div>}
      <small>What is kept and why is explained in the <Link to="/privacy">privacy policy</Link>.</small>
    </div>}
  </section>
}

function Redirect({ to }: { to: string }) {
  useEffect(() => { navigate(to, { replace: true }) }, [to])
  return null
}

function DashboardRoute() {
  const { session, ready, signOut } = useAuth()
  const { path } = useLocation()
  const handleSignOut = useCallback(() => { void signOut().finally(() => navigate('/sign-in', { replace: true })) }, [signOut])
  if (!ready) return <FullPageStatus title="Loading your workspace…" />
  if (!session) return <Redirect to={`/sign-in?next=${encodeURIComponent(path)}`} />
  return <AuthenticatedDashboard key={session.user.id} email={session.user.email ?? ''} onSignOut={handleSignOut} />
}

/** Signed-in visitors skip the auth screens. */
function GuestOnly({ children }: { children: ReactNode }) {
  const { session, ready } = useAuth()
  const { search } = useLocation()
  if (ready && session) return <Redirect to={safeNext(search.get('next'))} />
  return <>{children}</>
}

export default function App() {
  const { path } = useLocation()
  useEffect(() => { trackPageView(path) }, [path])
  // Public pages work even when Supabase Auth is not configured.
  switch (path) {
    case '/': return <LandingPage />
    case '/privacy': return <PrivacyPage />
    case '/terms': return <TermsPage />
    case '/support': case '/contact': return <SupportPage />
    case '/account-deleted': return <AccountDeletedPage />
  }
  if (!authConfigured || !supabase) return <InitialSetup />
  switch (path) {
    case '/sign-in': return <GuestOnly><SignInPage /></GuestOnly>
    case '/sign-up': return <GuestOnly><SignUpPage /></GuestOnly>
    case '/forgot-password': return <ForgotPasswordPage />
    case '/reset-password': return <ResetPasswordPage />
    case '/auth/callback': return <AuthCallbackPage />
    default:
      if (path === '/app' || path.startsWith('/app/')) return <DashboardRoute />
      return <NotFoundPage />
  }
}
