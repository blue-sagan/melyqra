import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AuthError } from '@supabase/supabase-js'
import { oauthProviderEnabled, supabase, siteUrl } from '../lib/supabase'
import { Link, navigate, safeNext, useLocation } from '../lib/router'
import { useAuth } from '../lib/auth'
import { BrandLockup, BrandLogo } from '../lib/brand'
import { usePageMeta } from '../lib/page-meta'
import { track } from '../lib/telemetry'

const MIN_PASSWORD = 10

/** Generic, non-enumerating messages for Supabase Auth errors. */
export function authErrorMessage(error: unknown): string {
  const code = (error as AuthError | null)?.code ?? ''
  const message = (error as Error | null)?.message ?? ''
  if (code === 'invalid_credentials') return 'Email or password is incorrect.'
  if (code === 'email_not_confirmed') return 'Confirm your email address first. Check your inbox and spam folder for the link.'
  if (code === 'weak_password') return `Choose a stronger password: at least ${MIN_PASSWORD} characters, not a common one.`
  if (code === 'same_password') return 'Your new password must be different from the old one.'
  if (code.startsWith('over_') || /rate limit/i.test(message)) return 'Too many attempts. Wait a few minutes and try again.'
  if (code === 'signup_disabled') return 'New sign-ups are paused right now.'
  if (/provider is not enabled|unsupported provider/i.test(message)) return 'GitHub sign-in is not switched on yet. Use email and password.'
  if (/fetch|network/i.test(message)) return 'Could not reach the sign-in service. Check your connection and try again.'
  return 'Something went wrong. Please try again.'
}

function AuthShell({ eyebrow, title, subtitle, children, footer }: { eyebrow: string; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  usePageMeta({ title, index: false })
  return <div className="auth-page">
    <aside className="auth-aside" aria-hidden="true">
      <Link to="/" className="auth-wordmark" tabIndex={-1}><BrandLogo tone="onDark" width={132} /></Link>
      <div className="auth-aside-copy">
        <p className="auth-kicker">M-PESA PAYMENT INFRASTRUCTURE</p>
        <h2>Every shilling accounted for.</h2>
        <p>STK Push collections, verified callbacks and signed webhooks in one ledger your whole team can trust.</p>
      </div>
      <ul className="auth-points">
        <li><i />Callbacks verified against Daraja before a payment is marked paid</li>
        <li><i />Roles enforced on the server, not in the browser</li>
        <li><i />Append-only audit trail for every privileged action</li>
      </ul>
    </aside>
    <main className="auth-main">
      <Link to="/" className="auth-wordmark auth-wordmark-mobile" aria-label="Melyqra Pay home"><BrandLockup tone="onLight" /></Link>
      <section className="auth-card" aria-labelledby="auth-title">
        <p className="auth-eyebrow">{eyebrow}</p>
        <h1 id="auth-title">{title}</h1>
        {subtitle && <p className="auth-subtitle">{subtitle}</p>}
        {children}
      </section>
      {footer && <div className="auth-footer">{footer}</div>}
    </main>
  </div>
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return <label className="auth-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}

function PasswordInput({ value, onChange, autoComplete, id }: { value: string; onChange: (value: string) => void; autoComplete: string; id?: string }) {
  const [visible, setVisible] = useState(false)
  return <span className="password-wrap">
    <input id={id} className="auth-input" type={visible ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} required minLength={autoComplete === 'new-password' ? MIN_PASSWORD : undefined} maxLength={72} />
    <button type="button" className="password-toggle" onClick={() => setVisible((current) => !current)} aria-label={visible ? 'Hide password' : 'Show password'}>{visible ? 'Hide' : 'Show'}</button>
  </span>
}

function Alert({ tone = 'error', children }: { tone?: 'error' | 'info' | 'success'; children: ReactNode }) {
  return <div className={`auth-alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>
}

function GitHubButton({ next, label }: { next: string; label: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function start() {
    if (!supabase) return
    setBusy(true)
    setError('')
    // Supabase answers a disabled provider with a raw JSON 400 page, so check
    // first and keep the visitor on the sign-in screen with a clear message.
    if (await oauthProviderEnabled('github') === false) {
      setError('GitHub sign-in is not switched on yet. Use email and password.')
      setBusy(false)
      return
    }
    const { data, error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: 'github',
      options: {
        redirectTo: siteUrl(`/auth/callback?next=${encodeURIComponent(next)}`),
        scopes: 'read:user user:email',
        skipBrowserRedirect: true,
      },
    })
    if (oauthError || !data?.url) {
      setError(authErrorMessage(oauthError ?? new Error('GitHub sign-in could not start. Try again.')))
      setBusy(false)
      return
    }
    window.location.assign(data.url)
  }
  return <>
    <button type="button" className="oauth-button" onClick={() => void start()} disabled={busy}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" /></svg>
      {busy ? 'Redirecting to GitHub…' : label}
    </button>
    {error && <Alert>{error}</Alert>}
  </>
}

function Divider() {
  return <div className="auth-divider"><span>or</span></div>
}

const SPAM_NOTE = 'Emails can take a few minutes to arrive. If you cannot find one, check your spam or promotions folder.'

export function SignInPage() {
  const { search } = useLocation()
  const next = safeNext(search.get('next'))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [resent, setResent] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setBusy(true)
    setError('')
    setUnconfirmed(false)
    const { error: signInError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (signInError) {
      setError(authErrorMessage(signInError))
      setUnconfirmed(signInError.code === 'email_not_confirmed')
      return
    }
    track('sign_in')
    navigate(next, { replace: true })
  }

  async function resend() {
    if (!supabase) return
    await supabase.auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: siteUrl(`/auth/callback?next=${encodeURIComponent(next)}`) } })
    setResent(true)
  }

  return <AuthShell eyebrow="WELCOME TO MELYQRA PAY" title="Sign in" subtitle="Access your merchant workspace."
    footer={<>New to Melyqra Pay? <Link to={`/sign-up${next !== '/app' ? `?next=${encodeURIComponent(next)}` : ''}`}>Create an account</Link></>}>
    <GitHubButton next={next} label="Continue with GitHub" />
    <Divider />
    <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate={false}>
      <Field label="Email address"><input className="auth-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required maxLength={254} autoFocus /></Field>
      <div className="auth-field-row"><span>Password</span><Link to="/forgot-password">Forgot password?</Link></div>
      <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
      {error && <Alert>{error}{unconfirmed && !resent && <> <button type="button" className="inline-link" onClick={() => void resend()}>Resend confirmation email</button></>}{resent && <> We sent a new link if the account exists.</>}</Alert>}
      <button className="auth-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <p className="auth-note">{SPAM_NOTE}</p>
  </AuthShell>
}

export function SignUpPage() {
  const { search } = useLocation()
  const next = safeNext(search.get('next'))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [resent, setResent] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setError('')
    if (password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters for your password.`)
    if (password !== confirm) return setError('The two passwords do not match.')
    setBusy(true)
    const address = email.trim()
    const { data, error: signUpError } = await supabase.auth.signUp({
      email: address,
      password,
      options: { emailRedirectTo: siteUrl(`/auth/callback?next=${encodeURIComponent(next)}`) },
    })
    setBusy(false)
    if (signUpError) return setError(authErrorMessage(signUpError))
    track('sign_up')
    if (data.session) return navigate(next, { replace: true })
    // Same screen whether or not the address already had an account (no enumeration).
    setSentTo(address)
  }

  async function resend() {
    if (!supabase) return
    await supabase.auth.resend({ type: 'signup', email: sentTo, options: { emailRedirectTo: siteUrl(`/auth/callback?next=${encodeURIComponent(next)}`) } })
    setResent(true)
  }

  if (sentTo) {
    return <AuthShell eyebrow="ALMOST THERE" title="Check your email" subtitle={<>We sent a confirmation link to <b>{sentTo}</b>. Open it on this device to activate your account.</>}
      footer={<>Already confirmed? <Link to="/sign-in">Sign in</Link></>}>
      <div className="check-email" aria-hidden="true">✉</div>
      <p className="auth-note">{SPAM_NOTE}</p>
      <p className="auth-note">If you were invited to a team, you will join it automatically once you sign in with this address.</p>
      {resent ? <Alert tone="success">If the address can receive mail, a new link is on its way.</Alert>
        : <button type="button" className="auth-secondary" onClick={() => void resend()}>Resend the link</button>}
    </AuthShell>
  }

  return <AuthShell eyebrow="GET STARTED" title="Create your account" subtitle="Set up a merchant workspace, or join one you were invited to."
    footer={<>Already have an account? <Link to={`/sign-in${next !== '/app' ? `?next=${encodeURIComponent(next)}` : ''}`}>Sign in</Link></>}>
    <GitHubButton next={next} label="Sign up with GitHub" />
    <Divider />
    <form className="auth-form" onSubmit={(event) => void submit(event)}>
      <Field label="Work email"><input className="auth-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required maxLength={254} autoFocus /></Field>
      <Field label="Password" hint={`At least ${MIN_PASSWORD} characters.`}><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></Field>
      <Field label="Confirm password"><PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" /></Field>
      {error && <Alert>{error}</Alert>}
      <button className="auth-submit" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
      <p className="auth-note auth-legal">By creating an account you agree to the <Link to="/terms">Terms of service</Link> and acknowledge the <Link to="/privacy">Privacy policy</Link>.</p>
    </form>
    <p className="auth-note">Melyqra Pay is in sandbox preview: live M-Pesa payments are not enabled yet.</p>
  </AuthShell>
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setBusy(true)
    setError('')
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: siteUrl('/reset-password') })
    setBusy(false)
    // Rate limits are worth surfacing; everything else gets the same neutral answer.
    if (resetError && (resetError.code?.startsWith('over_') || /rate limit/i.test(resetError.message))) return setError(authErrorMessage(resetError))
    setSent(true)
  }

  return <AuthShell eyebrow="ACCOUNT RECOVERY" title="Reset your password"
    subtitle={sent ? undefined : 'Enter the email you sign in with and we will send you a reset link.'}
    footer={<>Remembered it? <Link to="/sign-in">Back to sign in</Link></>}>
    {sent ? <>
      <Alert tone="success">If an account exists for <b>{email.trim()}</b>, a reset link is on its way. Open it on this device.</Alert>
      <p className="auth-note">{SPAM_NOTE}</p>
    </> : <form className="auth-form" onSubmit={(event) => void submit(event)}>
      <Field label="Email address"><input className="auth-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required maxLength={254} autoFocus /></Field>
      {error && <Alert>{error}</Alert>}
      <button className="auth-submit" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
    </form>}
  </AuthShell>
}

export function ResetPasswordPage() {
  const { session, ready } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setError('')
    if (password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters for your password.`)
    if (password !== confirm) return setError('The two passwords do not match.')
    setBusy(true)
    const { error: updateError } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (updateError) return setError(authErrorMessage(updateError))
    navigate('/app', { replace: true })
  }

  if (!ready) return <AuthShell eyebrow="ACCOUNT RECOVERY" title="Checking your link…"><p className="auth-note">One moment.</p></AuthShell>
  if (!session) {
    return <AuthShell eyebrow="ACCOUNT RECOVERY" title="This link has expired" subtitle="Reset links work once, for a limited time, on the device that requested them."
      footer={<Link to="/sign-in">Back to sign in</Link>}>
      <Link to="/forgot-password" className="auth-submit as-link">Request a new link</Link>
    </AuthShell>
  }
  return <AuthShell eyebrow="ACCOUNT RECOVERY" title="Choose a new password" subtitle={<>For <b>{session.user.email}</b></>}>
    <form className="auth-form" onSubmit={(event) => void submit(event)}>
      <Field label="New password" hint={`At least ${MIN_PASSWORD} characters.`}><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></Field>
      <Field label="Confirm new password"><PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" /></Field>
      {error && <Alert>{error}</Alert>}
      <button className="auth-submit" disabled={busy}>{busy ? 'Saving…' : 'Save password and continue'}</button>
    </form>
  </AuthShell>
}

/** Landing point for e-mail confirmation and GitHub OAuth (PKCE ?code= is exchanged by supabase-js). */
export function AuthCallbackPage() {
  const { session, ready } = useAuth()
  const { search } = useLocation()
  const next = safeNext(search.get('next'))
  const providerError = search.get('error_description') ?? search.get('error')

  useEffect(() => {
    if (ready && session) navigate(next, { replace: true })
  }, [ready, session, next])

  if (!ready || session) return <AuthShell eyebrow="SIGNING YOU IN" title="Just a moment…"><p className="auth-note">Securing your session.</p></AuthShell>
  return <AuthShell eyebrow="SIGN-IN INCOMPLETE" title="We could not finish signing you in"
    subtitle={providerError ? authErrorMessage(new Error(providerError)) : 'The link may have expired or been opened on a different device. If you just confirmed your email, sign in to continue.'}>
    <Link to={`/sign-in${next !== '/app' ? `?next=${encodeURIComponent(next)}` : ''}`} className="auth-submit as-link">Go to sign in</Link>
  </AuthShell>
}
