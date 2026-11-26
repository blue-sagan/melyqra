import { useEffect, useMemo, useState } from 'react'
import { Show, SignInButton, SignUpButton, UserButton, useAuth } from '@clerk/react'
import { createClient } from '@supabase/supabase-js'
import type { Database } from './types/database'
import './App.css'

type Payment = Database['public']['Tables']['payments']['Row']
type PaymentSummary = Pick<Payment, 'id' | 'merchant_reference' | 'amount' | 'currency' | 'status' | 'created_at'>
type View = 'overview' | 'transactions'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const clerkKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY

function money(amount: number, currency = 'KES') {
  return new Intl.NumberFormat('en-KE', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function AuthenticatedDashboard() {
  const { getToken, userId, orgId } = useAuth()
  const [payments, setPayments] = useState<PaymentSummary[]>([])
  const [view, setView] = useState<View>('overview')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshId, setRefreshId] = useState(0)
  const client = useMemo(() => createClient<Database>(supabaseUrl, supabaseKey, {
    accessToken: async () => getToken(),
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }), [getToken])

  useEffect(() => {
    let live = true
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      setError('')
      setPayments([])
      const { data, error: queryError } = await client.from('payments')
        .select('id, merchant_reference, amount, currency, status, created_at')
        .order('created_at', { ascending: false }).limit(100).abortSignal(controller.signal)
      if (!live) return
      if (queryError) setError('We couldn’t load authorized payment records. Refresh, or check that your workspace access is active.')
      else setPayments(data ?? [])
      setLoading(false)
    }
    void load()
    return () => { live = false; controller.abort() }
  }, [client, userId, orgId, refreshId])

  const successful = payments.filter((payment) => payment.status === 'succeeded')
  const failed = payments.filter((payment) => payment.status === 'failed')
  const pending = payments.filter((payment) => ['created', 'pending'].includes(payment.status))
  const paidVolume = successful.reduce((sum, payment) => sum + payment.amount, 0)

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#overview" aria-label="Melyqra home"><span className="brand-accent" aria-hidden="true"/><span>MELYQRA<small>PAYMENT INFRASTRUCTURE</small></span></a>
      <div className="workspace-label">WORKSPACE</div>
      <div className="merchant-switch"><span className="merchant-avatar">M</span><span><b>Merchant workspace</b><small>Account workspace</small></span></div>
      <div className="nav-label">PAYMENTS</div>
      <button className={`nav-item ${view === 'overview' ? 'active' : ''}`} onClick={() => setView('overview')}><span className="nav-icon">◫</span> Overview</button>
      <button className={`nav-item ${view === 'transactions' ? 'active' : ''}`} onClick={() => setView('transactions')}><span className="nav-icon">⇄</span> Transactions <span className="nav-count">{payments.length}</span></button>
      <div className="nav-label spaced">ACCOUNT</div>
      <div className="sidebar-note"><span className="secure-dot" /> Secure connection<br/><small>Clerk session · Supabase RLS</small></div>
      <div className="sidebar-footer"><span className="secure-dot"/><span><b>Protected workspace</b><small>Merchant data is RLS-scoped</small></span></div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>{view === 'overview' ? 'Overview' : 'Transactions'}</b></div><div className="top-actions"><span className="environment"><i /> PREVIEW</span><div className="divider"/><UserButton /></div></header>
      <div className="content">
        <div className="welcome-row"><div><div className="eyebrow">MELYQRA MERCHANT WORKSPACE <span className="live-label"><i/> DATABASE RECORDS</span></div><h1>{view === 'overview' ? 'Payment overview' : 'Transactions'}</h1><p className="subtitle">A clear view of payments moving through your business.</p></div><div className="range-select" aria-label="Record coverage">Latest 100 records</div></div>

        {error && <div className="notice error-notice" role="alert"><span aria-hidden="true">!</span><div><b>Couldn’t load payment records</b><small>{error}</small></div><button className="retry-button" onClick={() => setRefreshId((current) => current + 1)}>Refresh</button></div>}
        {!error && !loading && payments.length === 0 && <div className="notice info-notice"><span>i</span><div><b>No payment records are visible for this session</b><small>Supabase RLS is active. The Clerk session must include an authorized merchant_id claim before this workspace can show data.</small></div></div>}

        {view === 'overview' && <>
          <section className="metrics-grid" aria-label="Payment metrics">
            <Metric title="PAYMENT VOLUME" value={loading ? '—' : money(paidVolume)} change="Successful total in loaded records" icon="↗" tone="gold" />
            <Metric title="SUCCESSFUL PAYMENTS" value={loading ? '—' : successful.length.toLocaleString('en-KE')} change="In the latest 100 visible records" icon="✓" tone="green" />
            <Metric title="PENDING PAYMENTS" value={loading ? '—' : pending.length.toLocaleString('en-KE')} change="In the latest 100 visible records" icon="◷" tone="amber" />
            <Metric title="FAILED PAYMENTS" value={loading ? '—' : failed.length.toLocaleString('en-KE')} change="In the latest 100 visible records" icon="×" tone="red" />
          </section>
          <section className="panel transaction-panel"><div className="panel-heading"><div><h2>Recent transactions</h2><p>Latest payment activity from your account</p></div><button className="text-action" onClick={() => setView('transactions')}>View records <span>→</span></button></div><TransactionTable payments={payments.slice(0, 6)} loading={loading} /></section>
          <section className="trust-row"><span className="lock" aria-hidden="true">◈</span><span>Payment data is protected by row-level security</span><span className="trust-divider" aria-hidden="true">·</span><span>Numbers reflect confirmed database records only</span>{!loading && !error && <span className="trust-status"><i/> Connected to Melyqra Postgres</span>}</section>
        </>}
        {view === 'transactions' && <section className="panel transaction-panel full-transactions"><div className="panel-heading"><div><h2>All transactions</h2><p>Showing the latest 100 records permitted for this merchant</p></div><button className="text-action" onClick={() => setRefreshId((current) => current + 1)}>Refresh records <span>↻</span></button></div><TransactionTable payments={payments} loading={loading} /></section>}
        <footer className="page-footer"><span>© 2026 Melyqra</span><span>Independent payment infrastructure for Kenya</span></footer>
      </div>
    </main>
  </div>
}

function Metric({ title, value, change, icon, tone }: { title: string; value: string; change: string; icon: string; tone: string }) {
  return <article className="metric-card"><div className="metric-top"><span>{title}</span><span className={`metric-icon ${tone}`}>{icon}</span></div><div className="metric-value">{value}</div><div className="metric-foot"><span className={`metric-symbol ${tone}`}>●</span>{change}</div></article>
}

function TransactionTable({ payments, loading }: { payments: PaymentSummary[]; loading: boolean }) {
  if (loading) return <div className="table-state">Loading records from Supabase…</div>
  if (payments.length === 0) return <div className="table-state">No transactions to display.</div>
  return <div className="table-scroll"><table><thead><tr><th scope="col">PAYMENT</th><th scope="col">REFERENCE</th><th scope="col">DATE</th><th scope="col">AMOUNT</th><th scope="col">STATUS</th></tr></thead><tbody>{payments.map((payment) => <tr key={payment.id}><td><span className="payment-symbol" aria-hidden="true">M</span><span className="payment-id">{payment.id}</span></td><td>{payment.merchant_reference || '—'}</td><td>{formatDate(payment.created_at)}</td><td className="amount">{money(payment.amount, payment.currency)}</td><td><span className={`status-pill ${payment.status}`}><i aria-hidden="true"/>{payment.status}</span></td></tr>)}</tbody></table></div>
}

function InitialSetup() {
  return <div className="setup-screen"><div className="setup-card"><span className="brand-accent setup-accent" aria-hidden="true"/><p className="eyebrow">{import.meta.env.DEV ? 'INITIAL SETUP' : 'MELYQRA MERCHANT PORTAL'}</p><h1>{import.meta.env.DEV ? 'Connect your Melyqra workspace' : 'Merchant access is being prepared'}</h1><p>{import.meta.env.DEV ? <>Add the Clerk publishable key and the Melyqra Supabase URL and publishable key to <code>.env.local</code>. No service-role key belongs in the browser.</> : 'Secure merchant sign-in is not configured yet. This preview does not process payments.'}</p>{import.meta.env.DEV && <div className="setup-steps"><span>01</span> Configure Clerk as a Supabase third-party auth provider<span>02</span> Add a trusted merchant_id claim to the Clerk session token<span>03</span> Sign in to load data protected by RLS</div>}</div></div>
}

function AuthGate() {
  return <Show when="signed-out"><div className="setup-screen"><div className="setup-card"><span className="brand-accent setup-accent" aria-hidden="true"/><p className="eyebrow">MELYQRA MERCHANT PORTAL</p><h1>Payments, with clarity.</h1><p>Sign in to your secure merchant workspace.</p><div className="auth-actions"><SignInButton mode="modal">Sign in</SignInButton><SignUpButton mode="modal">Create account</SignUpButton></div><small className="auth-caption">Authentication is managed securely by Clerk.</small></div></div></Show>
}

function SignedInWorkspace() {
  const { userId, orgId } = useAuth()
  return <AuthenticatedDashboard key={`${userId ?? 'user'}:${orgId ?? 'merchant'}`} />
}

export default function App() {
  if (!clerkKey || !supabaseUrl || !supabaseKey) return <InitialSetup />
  return <><Show when="signed-in"><SignedInWorkspace /></Show><AuthGate /></>
}
