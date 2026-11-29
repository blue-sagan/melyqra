import { useState } from 'react'
import { Link } from '../lib/router'
import { useAuth } from '../lib/auth'
import { BrandLockup } from '../lib/brand'
import { Icon } from '../lib/icons'

// Installers are attached to GitHub Releases by .github/workflows/apps.yml with
// stable file names, so /latest/download/<name> always serves the newest build.
const RELEASES = 'https://github.com/blue-sagan/melyqra/releases'
const downloads = {
  android: `${RELEASES}/latest/download/MelyqraPay-android.apk`,
  windows: `${RELEASES}/latest/download/MelyqraPay-Setup.exe`,
}

type Platform = 'android' | 'ios' | 'windows' | 'other'
function detectPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'other'
  const ua = navigator.userAgent
  if (/Android/i.test(ua)) return 'android'
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Windows/i.test(ua)) return 'windows'
  return 'other'
}
/** True inside the Melyqra Pay Android/iOS app (capacitor.config.json → appendUserAgent). */
const inNativeApp = () => typeof navigator !== 'undefined' && navigator.userAgent.includes('MelyqraPayApp')

const features = [
  { icon: '⇄', title: 'STK Push collections', body: 'Send Lipa na M-Pesa prompts to your customers on your own Paybill or Buy Goods number, with idempotent payment intents.' },
  { icon: '✓', title: 'Verified, not assumed', body: 'Every callback is matched and re-queried against Daraja before a payment is marked paid. Stuck payments are re-checked automatically.' },
  { icon: '⇅', title: 'Signed webhooks', body: 'HMAC-SHA256 signed events with timestamps, so your systems can trust what they receive. Failed deliveries retry with backoff.' },
  { icon: '◇', title: 'Team roles that hold', body: 'Owner, admin, developer, finance, operations and analyst roles, enforced on the server for every request.' },
  { icon: '↩', title: 'Refund workflow', body: 'Request, approve and record refunds with separation of duties and a full audit trail.' },
  { icon: '▤', title: 'Settlements & exports', body: 'Reconcile settlements against payments and export bounded CSV reports for your accountant.' },
]

const steps = [
  { title: 'Create your account', body: 'Sign up with email or GitHub and create your merchant workspace. You become its owner.' },
  { title: 'Add your M-Pesa number', body: 'Connect the Paybill or Till you already own. Your passkey is encrypted at rest.' },
  { title: 'Integrate with an API key', body: 'Create scoped test keys, start payments from your checkout and receive signed webhooks.' },
  { title: 'Go live', body: 'Switch on production once Safaricom has approved your Daraja app. Live payments are not available yet during the preview.' },
]

const faqs = [
  { q: 'Can I take live payments today?', a: 'Not yet. Melyqra is in sandbox preview: you can explore the workspace and integrate against the Daraja sandbox, but no real money moves until live payments are switched on.' },
  { q: 'Does Melyqra hold my money?', a: 'No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.' },
  { q: 'Which M-Pesa products are supported?', a: 'Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. Refund execution through M-Pesa reversals is planned and not enabled yet.' },
  { q: 'How do I join my team’s workspace?', a: 'Ask an owner or admin to invite your email address. Then create an account with that same address and confirm it, and you will be added automatically.' },
  { q: 'How is my account protected?', a: 'Passwords are handled by Supabase Auth, every dashboard request is verified on the server, and privileged actions are written to an append-only audit log.' },
]

export function LandingPage() {
  const { session } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [open, setOpen] = useState<number | null>(0)
  const [platform] = useState(detectPlatform)
  const [showApps] = useState(() => !inNativeApp())

  return <div className="landing">
    <header className="landing-nav">
      <Link to="/" className="landing-wordmark" aria-label="Melyqra Pay home"><BrandLockup tone="onDark" tagline /></Link>
      <button className="menu-toggle" aria-expanded={menuOpen} aria-controls="landing-links" onClick={() => setMenuOpen((current) => !current)}>{menuOpen ? 'Close' : 'Menu'}</button>
      <nav id="landing-links" className={`landing-links ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen(false)}>
        <a href="#features">Features</a>
        <a href="#how-it-works">How it works</a>
        <a href="#security">Security</a>
        {showApps && <a href="#apps">Get the app</a>}
        <a href="#faq">FAQ</a>
        {session
          ? <Link to="/app" className="nav-cta">Open dashboard</Link>
          : <><Link to="/sign-in" className="nav-signin">Sign in</Link><Link to="/sign-up" className="nav-cta">Create account</Link></>}
      </nav>
    </header>

    <section className="hero">
      <div className="hero-copy">
        <p className="preview-badge"><i aria-hidden="true" /> Sandbox preview · live payments not enabled yet</p>
        <h1>M-Pesa payments, with a ledger you can trust.</h1>
        <p className="hero-lede">Melyqra Pay is the M-Pesa merchant dashboard for Kenyan businesses: STK Push collections, verified payment status, signed webhooks, refunds and settlements, in one secure workspace for your whole team.</p>
        <div className="hero-actions">
          {session
            ? <Link to="/app" className="cta-primary">Open your dashboard</Link>
            : <><Link to="/sign-up" className="cta-primary">Create merchant account</Link><Link to="/sign-in" className="cta-secondary">Sign in</Link></>}
        </div>
        <p className="hero-footnote">Free during the preview. Built in Nairobi.</p>
      </div>
      <div className="hero-visual" aria-label="How a Melyqra payment moves">
        <div className="flow-card">
          <p className="flow-title">LIFE OF A PAYMENT</p>
          <ol className="flow-steps">
            <li><span className="flow-dot gold" /><div><b>Payment intent created</b><small>Idempotent, scoped to your workspace</small></div></li>
            <li><span className="flow-dot" /><div><b>STK Push sent</b><small>Customer approves on their phone</small></div></li>
            <li><span className="flow-dot" /><div><b>Callback verified</b><small>Matched and re-queried with Daraja</small></div></li>
            <li><span className="flow-dot green" /><div><b>Marked paid</b><small>Signed webhook sent to your server</small></div></li>
          </ol>
          <p className="flow-caption">Illustration of the payment flow, not live data.</p>
        </div>
      </div>
    </section>

    <section id="features" className="landing-section">
      <p className="section-kicker">FEATURES</p>
      <h2>Everything between “Pay” and “Paid”.</h2>
      <div className="feature-grid">
        {features.map((feature) => <article key={feature.title} className="feature-card"><span className="feature-icon" aria-hidden="true">{feature.icon}</span><h3>{feature.title}</h3><p>{feature.body}</p></article>)}
      </div>
    </section>

    <section id="how-it-works" className="landing-section alt">
      <p className="section-kicker">HOW IT WORKS</p>
      <h2>From sign-up to first payment.</h2>
      <ol className="steps-grid">
        {steps.map((step, index) => <li key={step.title}><span className="step-number">{String(index + 1).padStart(2, '0')}</span><h3>{step.title}</h3><p>{step.body}</p></li>)}
      </ol>
    </section>

    <section id="security" className="landing-section security">
      <div>
        <p className="section-kicker">SECURITY</p>
        <h2>Built so mistakes are hard to make.</h2>
        <p className="security-lede">Payments software should fail closed. Melyqra checks identity and permission on the server for every request, and keeps every merchant’s data isolated in the database.</p>
      </div>
      <ul className="security-list">
        <li><b>Tenant isolation</b><span>Merchant data is separated at the database layer, with tests that prove one workspace cannot touch another.</span></li>
        <li><b>Encrypted secrets</b><span>Passkeys and webhook signing secrets are encrypted with rotating keys and never sent to the browser.</span></li>
        <li><b>Append-only audit</b><span>Key, refund, team and webhook changes are recorded and cannot be edited or deleted.</span></li>
        <li><b>Scoped API keys</b><span>Separate test and live keys with explicit scopes. Only owners and admins can manage live keys.</span></li>
      </ul>
    </section>

    {showApps && <section id="apps" className="landing-section alt apps">
      <p className="section-kicker">GET THE APP</p>
      <h2>Melyqra Pay on your phone and desktop.</h2>
      <p className="apps-lede">The same secure workspace, in its own app. Sign in with your Melyqra Pay account; nothing about your payments is stored on the device.</p>
      <div className="apps-grid">
        <article className={`app-card ${platform === 'android' ? 'is-current' : ''}`}>
          <span className="app-icon"><Icon name="phone" size={24} /></span>
          <h3>Android</h3>
          <p>For Android 7 and newer. Download the app on your phone and open it. The first time, Android asks you to allow installs from your browser.</p>
          <a className="app-download" href={downloads.android} rel="noopener"><Icon name="download" size={20} /> Download for Android</a>
          <small>APK file · Google Play listing coming later</small>
        </article>
        <article className={`app-card ${platform === 'windows' ? 'is-current' : ''}`}>
          <span className="app-icon"><Icon name="desktop" size={24} /></span>
          <h3>Windows</h3>
          <p>For Windows 10 and 11. Run the installer; it adds Melyqra Pay to your Start menu. If SmartScreen appears, choose More info, then Run anyway.</p>
          <a className="app-download" href={downloads.windows} rel="noopener"><Icon name="download" size={20} /> Download for Windows</a>
          <small>Installer (.exe) · <a href={`${RELEASES}/latest`} rel="noopener">other formats</a></small>
        </article>
        <article className={`app-card ${platform === 'ios' ? 'is-current' : ''}`}>
          <span className="app-icon"><Icon name="phone" size={24} /></span>
          <h3>iPhone and iPad</h3>
          <p>Open this site in Safari, tap the Share button, then <b>Add to Home Screen</b>. Melyqra Pay opens full screen like an app.</p>
          <span className="app-download is-muted">App Store version coming soon</span>
          <small>Use Safari for Add to Home Screen</small>
        </article>
      </div>
    </section>}

    <section id="faq" className="landing-section faq">
      <p className="section-kicker">FAQ</p>
      <h2>Questions, answered.</h2>
      <div className="faq-list">
        {faqs.map((item, index) => <div key={item.q} className={`faq-item ${open === index ? 'open' : ''}`}>
          <button aria-expanded={open === index} aria-controls={`faq-${index}`} onClick={() => setOpen(open === index ? null : index)}>{item.q}<span aria-hidden="true">{open === index ? '−' : '+'}</span></button>
          <div id={`faq-${index}`} role="region" hidden={open !== index}><p>{item.a}</p></div>
        </div>)}
      </div>
    </section>

    <section className="landing-cta">
      <h2>Ready to see your payments clearly?</h2>
      <p>Create a workspace in minutes and integrate against the sandbox today.</p>
      {session ? <Link to="/app" className="cta-primary">Open your dashboard</Link> : <Link to="/sign-up" className="cta-primary">Create merchant account</Link>}
    </section>

    <footer className="landing-footer">
      <div className="landing-footer-about">
        <span className="landing-wordmark small"><BrandLockup tone="onLight" size="sm" /></span>
        <p>Accept M-Pesa payments with STK Push, verified payment status, signed webhooks, refunds and settlements: one secure dashboard for Kenyan businesses. Available on Android, Windows and iPhone.</p>
      </div>
      <span>© {new Date().getFullYear()} Melyqra Pay · Nairobi, Kenya</span>
      <span>M-Pesa is a trademark of Safaricom PLC. Melyqra Pay is not affiliated with Safaricom.</span>
    </footer>
  </div>
}
