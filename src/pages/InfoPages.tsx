// Public information pages: privacy policy, terms of service, support,
// account-deleted confirmation and the 404 page. They render without Supabase
// configuration so they always work, including for signed-out visitors.
import type { ReactNode } from 'react'
import { BrandLockup } from '../lib/brand'
import { Link, useLocation } from '../lib/router'
import { useAuth } from '../lib/auth'
import { usePageMeta } from '../lib/page-meta'

export const SUPPORT_EMAIL = 'noreplympay@melyqratech.site'
const UPDATED = 'November 2026'
const DOCS_URL = 'https://github.com/blue-sagan/melyqra/blob/main/docs/api.md'

export function SiteHeader() {
  const { session } = useAuth()
  return <header className="landing-nav doc-nav">
    <Link to="/" className="landing-wordmark" aria-label="Melyqra Pay home"><BrandLockup tone="onDark" tagline /></Link>
    <nav className="doc-nav-links" aria-label="Account">
      {session
        ? <Link to="/app" className="nav-cta">Open dashboard</Link>
        : <><Link to="/sign-in" className="nav-signin">Sign in</Link><Link to="/sign-up" className="nav-cta">Create account</Link></>}
    </nav>
  </header>
}

export function SiteFooter() {
  return <footer className="landing-footer">
    <div className="landing-footer-about">
      <span className="landing-wordmark small"><BrandLockup tone="onLight" size="sm" /></span>
      <p>Accept M-Pesa payments with STK Push, verified payment status, signed webhooks, refunds and settlements: one secure dashboard for Kenyan businesses. Available on Android, Windows and iPhone.</p>
    </div>
    <nav className="footer-links" aria-label="Legal and support">
      <Link to="/support">Support</Link>
      <Link to="/privacy">Privacy policy</Link>
      <Link to="/terms">Terms of service</Link>
      <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
    </nav>
    <div className="footer-legal">
      <span>© {new Date().getFullYear()} Melyqra Pay · Nairobi, Kenya</span>
      <span>M-Pesa is a trademark of Safaricom PLC. Melyqra Pay is not affiliated with Safaricom.</span>
    </div>
  </footer>
}

function DocShell({ kicker, title, intro, children }: { kicker: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return <div className="landing doc-page">
    <SiteHeader />
    <main className="doc-main" id="main">
      <p className="section-kicker">{kicker}</p>
      <h1 className="doc-title">{title}</h1>
      {intro && <div className="doc-intro">{intro}</div>}
      <div className="doc-body">{children}</div>
    </main>
    <SiteFooter />
  </div>
}

function Mail({ subject, children }: { subject?: string; children?: ReactNode }) {
  const href = `mailto:${SUPPORT_EMAIL}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`
  return <a href={href}>{children ?? SUPPORT_EMAIL}</a>
}

export function PrivacyPage() {
  usePageMeta({ title: 'Privacy policy', path: '/privacy', description: 'How Melyqra Pay collects, uses, shares and protects personal data, and how to exercise your rights under the Kenya Data Protection Act, 2019.' })
  return <DocShell kicker="LEGAL" title="Privacy policy" intro={<><p>Last updated: {UPDATED}</p><p>This policy explains what personal data Melyqra Pay collects, why, who we share it with and the choices you have. It is written to match how the service actually works today.</p></>}>
    <h2 id="who">1. Who we are</h2>
    <p>Melyqra Pay (“Melyqra”, “we”, “us”) is a product of Melyqra Tech, based in Nairobi, Kenya. It is a merchant dashboard and API that lets businesses start M-Pesa STK Push payments to their own Paybill or Till number, verify the results and keep a record of them.</p>
    <p>Contact for anything in this policy, including data protection requests: <Mail subject="Privacy request" />.</p>

    <h2 id="roles">2. Our role</h2>
    <ul>
      <li><b>Merchant account holders and their team members:</b> we decide how your account data is used, so we are the <b>data controller</b> under the Kenya Data Protection Act, 2019.</li>
      <li><b>Customers who pay a merchant</b> (for example, the phone number that receives an M-Pesa prompt): we process that data <b>on behalf of the merchant</b>, as a <b>data processor</b>. The merchant is the controller and is responsible for telling their customers how their data is used. If you paid a business through Melyqra Pay, contact that business first; we will help them answer your request.</li>
    </ul>

    <h2 id="collect">3. What we collect</h2>
    <h3>Your account</h3>
    <ul>
      <li>Email address and a password. Passwords are hashed by our authentication provider; we never see or store them in plain text.</li>
      <li>If you sign in with GitHub: the email address, username, display name and profile picture address that GitHub shares with us.</li>
      <li>Two-factor authentication settings if you turn them on, sign-in times and session tokens.</li>
    </ul>
    <h3>Your workspace</h3>
    <ul>
      <li>Business name, team members’ email addresses, roles and invitations.</li>
      <li>M-Pesa shortcodes, account references and Daraja passkeys. Passkeys and webhook signing secrets are encrypted before storage and are never shown again.</li>
      <li>API keys, stored only as one-way hashes, plus their name, scopes and last-used time.</li>
      <li>An append-only audit trail of privileged actions: which account did what, and when.</li>
      <li>API request logs: endpoint, method, response status, timing and which API key was used. We do not store IP addresses in these logs.</li>
    </ul>
    <h3>Payments you process</h3>
    <ul>
      <li>For each payment: the customer’s phone number, amount, your reference and description, the M-Pesa receipt number, result codes and the callback data Safaricom returns.</li>
      <li>For hosted checkout: the website the checkout was opened from and the return address you set.</li>
    </ul>
    <p>We never see or collect M-Pesa PINs, and we do not process card details.</p>
    <h3>Website analytics (no cookies)</h3>
    <p>To understand which pages are useful we record: the page path (without any query string), the referring website, a campaign tag if present, your device type (mobile, tablet, desktop or our app) and a random identifier that lasts only for the current browser tab. We do <b>not</b> use cookies or third-party trackers, we do <b>not</b> store your IP address with these records and we do <b>not</b> link them to your account. If your browser sends “Do Not Track” or “Global Privacy Control”, no analytics are recorded at all.</p>
    <h3>Error reports</h3>
    <p>When the website crashes, we receive the error message and technical stack trace, the page path, the app version, your browser family and your device type. Emails, phone numbers, keys and tokens are removed automatically before anything is stored.</p>
    <h3>Support</h3>
    <p>If you email us, we keep the conversation so we can help you.</p>

    <h2 id="use">4. How we use data, and our legal basis</h2>
    <ul>
      <li><b>To provide the service</b> you signed up for: sign-in, workspaces, starting and verifying payments, webhooks, refunds and settlements (performance of a contract).</li>
      <li><b>To keep the service secure</b>: rate limiting, fraud and abuse prevention, audit trails, error tracking (legitimate interests).</li>
      <li><b>To meet legal obligations</b>, such as keeping payment records for tax purposes (legal obligation).</li>
      <li><b>To send service emails</b>: account confirmation, password reset and team invitations. We do not send marketing email.</li>
      <li><b>To improve the product</b> using the cookie-free analytics described above (legitimate interests).</li>
    </ul>
    <p>We do not sell personal data, show advertising or use your data for profiling.</p>

    <h2 id="share">5. Who we share data with</h2>
    <p>We use a small number of service providers (sub-processors) who act on our instructions:</p>
    <div className="table-scroll"><table className="doc-table"><thead><tr><th scope="col">Provider</th><th scope="col">What for</th><th scope="col">Where</th></tr></thead><tbody>
      <tr><td>Supabase</td><td>Database, authentication and server functions</td><td>AWS, Ireland (EU)</td></tr>
      <tr><td>Cloudflare</td><td>Hosting the website, content delivery and protection against attacks (processes IP addresses to deliver pages)</td><td>Global network</td></tr>
      <tr><td>Resend</td><td>Sending account and invitation emails</td><td>United States</td></tr>
      <tr><td>Safaricom (M-Pesa Daraja)</td><td>Sending the payment prompt and confirming the result (phone number, amount, shortcode, reference)</td><td>Kenya</td></tr>
      <tr><td>GitHub</td><td>Sign-in with GitHub (only if you choose it) and hosting app downloads</td><td>United States</td></tr>
    </tbody></table></div>
    <p>Payment events are also sent to the webhook address <b>you</b> configure, signed so your server can verify them. We may disclose data if required by Kenyan law or a valid court order.</p>

    <h2 id="transfers">6. International transfers</h2>
    <p>Our main database is in Ireland, and some providers are in the United States. We rely on providers that offer appropriate safeguards for personal data, as required by section 48 of the Data Protection Act, 2019.</p>

    <h2 id="retention">7. How long we keep data</h2>
    <ul>
      <li><b>Account data</b>: while your account exists. When you delete your account, your login, sessions and workspace access are removed immediately.</li>
      <li><b>Payment records</b> (payments, refunds, settlements and their history): kept for at least five years after the transaction, because Kenyan tax law requires businesses to keep transaction records. When a workspace with payment history is closed, its API keys are revoked, its secrets are erased and it can no longer take payments, but the payment ledger is retained for that period.</li>
      <li><b>Analytics</b>: 13 months. <b>Error reports</b>: 90 days. Both are deleted automatically.</li>
      <li><b>Backups</b> are overwritten on a rolling schedule, so deleted data can remain in a backup for a short period afterwards.</li>
    </ul>

    <h2 id="security">8. Security</h2>
    <p>All traffic uses HTTPS. Secrets are encrypted at rest, API keys are stored as hashes, access to data is checked on the server for every request, team roles limit what each person can do, and two-factor authentication is available. No system is perfectly secure; if we become aware of a breach affecting your data we will notify you and the Office of the Data Protection Commissioner as the law requires.</p>

    <h2 id="rights">9. Your rights</h2>
    <p>Under the Data Protection Act, 2019 you can ask to access, correct or delete your personal data, object to its processing, or receive a copy in a portable format.</p>
    <ul>
      <li><b>Delete your account yourself</b>: sign in, open <b>Settings</b> and use <b>Delete account</b>.</li>
      <li>For anything else, email <Mail subject="Data protection request" /> from the address on your account. We will respond within the time the law allows.</li>
      <li>You can complain to the Office of the Data Protection Commissioner (ODPC) at <a href="https://www.odpc.go.ke" rel="noopener noreferrer" target="_blank">www.odpc.go.ke</a>.</li>
    </ul>

    <h2 id="children">10. Children</h2>
    <p>Melyqra Pay is a business service and is not intended for anyone under 18.</p>

    <h2 id="changes">11. Changes to this policy</h2>
    <p>If we make material changes we will update the date above and, where appropriate, tell account holders by email before the change takes effect.</p>
  </DocShell>
}

export function TermsPage() {
  usePageMeta({ title: 'Terms of service', path: '/terms', description: 'The terms that apply when you use Melyqra Pay, the M-Pesa merchant dashboard and API for Kenyan businesses.' })
  return <DocShell kicker="LEGAL" title="Terms of service" intro={<><p>Last updated: {UPDATED}</p><p>These terms are an agreement between you and Melyqra Tech for the use of Melyqra Pay. By creating an account or using the service you agree to them. If you use Melyqra Pay for a business, you confirm that you can accept these terms on its behalf.</p></>}>
    <h2 id="preview">1. Sandbox preview</h2>
    <p>Melyqra Pay is currently a <b>sandbox preview</b>. Live M-Pesa collections are not enabled. Features may change, and the service is provided without any uptime commitment. We will update these terms before live payments are offered.</p>

    <h2 id="service">2. What Melyqra Pay does, and does not do</h2>
    <ul>
      <li>Melyqra Pay starts M-Pesa STK Push payments to the Paybill or Till number <b>you</b> connect, verifies the result with Safaricom and records it.</li>
      <li><b>We do not hold, receive or move your money.</b> Customer payments go from M-Pesa directly to your shortcode. Settlement is between you and Safaricom.</li>
      <li>We are not a bank. M-Pesa is operated by Safaricom PLC; its own terms apply to your M-Pesa and Daraja accounts.</li>
    </ul>

    <h2 id="account">3. Your account</h2>
    <ul>
      <li>You must be at least 18 and give accurate information.</li>
      <li>Keep your password, API keys, Daraja passkeys and webhook secrets confidential. You are responsible for activity in your workspace, including by team members you invite.</li>
      <li>Tell us promptly at <Mail subject="Security" /> if you suspect unauthorised access.</li>
    </ul>

    <h2 id="merchant">4. Your responsibilities as a merchant</h2>
    <ul>
      <li>Only connect shortcodes and Daraja credentials that you own or are authorised to use.</li>
      <li>Follow the laws that apply to your business, including consumer protection, tax and anti-money-laundering rules.</li>
      <li>You are the data controller for your customers’ data. Have a lawful basis for using their phone numbers, and tell them how you use their data.</li>
      <li>Give your customers clear prices, your own refund policy and a way to contact you.</li>
      <li>Treat a payment as complete only after the signed <code>payment.succeeded</code> webhook or the dashboard shows it as verified.</li>
    </ul>

    <h2 id="acceptable-use">5. Acceptable use</h2>
    <p>You must not use Melyqra Pay to:</p>
    <ul>
      <li>commit fraud, sell illegal goods or services, or launder money;</li>
      <li>send payment prompts to people who did not ask to pay you, or test against phone numbers without the owner’s consent;</li>
      <li>bypass rate limits, probe or attack the service, or access data that is not yours;</li>
      <li>resell or white-label the service without our written permission.</li>
    </ul>

    <h2 id="fees">6. Fees</h2>
    <p>Melyqra Pay is free during the preview. We will give at least 30 days’ notice by email before introducing any fees, and you can delete your account before they apply. Safaricom’s own M-Pesa charges are separate and are not set by us.</p>

    <h2 id="suspension">7. Suspension and ending the service</h2>
    <ul>
      <li>You can stop using Melyqra Pay at any time and delete your account from <b>Settings → Delete account</b>.</li>
      <li>We may suspend or close a workspace that breaks these terms, puts others at risk or where the law requires it. Where reasonable, we will tell you first and explain why.</li>
      <li>After an account or workspace is closed, data is kept or deleted as described in our <Link to="/privacy">privacy policy</Link>.</li>
    </ul>

    <h2 id="ip">8. Your data and our software</h2>
    <p>You keep ownership of the data you put into Melyqra Pay. You give us permission to process it only to provide and secure the service. We own the Melyqra Pay software, brand and documentation. M-Pesa is a trademark of Safaricom PLC; Melyqra Pay is not affiliated with Safaricom.</p>

    <h2 id="liability">9. Disclaimers and liability</h2>
    <p>To the extent the law allows, the service is provided “as is” during the preview, without warranties of any kind. We are not liable for indirect or consequential losses, lost profits, or failures caused by Safaricom, network operators or other third parties. Our total liability for any claim is limited to the greater of the fees you paid us in the 12 months before the claim and KES 10,000. Nothing in these terms limits liability that cannot be limited under Kenyan law.</p>
    <p>You agree to cover losses we suffer because of your breach of these terms or your unlawful use of the service.</p>

    <h2 id="law">10. Governing law</h2>
    <p>These terms are governed by the laws of Kenya. Disputes will be handled by the courts of Nairobi, unless we agree to resolve them another way, such as mediation.</p>

    <h2 id="changes">11. Changes</h2>
    <p>We may update these terms. For material changes we will give account holders reasonable notice by email. Continuing to use the service after a change takes effect means you accept it.</p>

    <h2 id="contact">12. Contact</h2>
    <p>Questions about these terms: <Mail subject="Terms of service" />.</p>
  </DocShell>
}

const SUPPORT_TOPICS: { q: string; a: ReactNode }[] = [
  { q: 'I did not get the confirmation or password-reset email', a: <>Check your spam or promotions folder for mail from <b>{SUPPORT_EMAIL}</b>. Links expire after one hour. You can request a new password link from <Link to="/forgot-password">Forgot password</Link>, or a new confirmation link from the sign-up screen.</> },
  { q: 'Sign in with GitHub is not working', a: <>Make sure your GitHub account has a verified email address. If you first signed up with email and password, sign in that way using the same address.</> },
  { q: 'I was invited to a team but cannot see it', a: <>Sign up or sign in with <b>exactly</b> the email address the invitation was sent to. You will join the workspace automatically.</> },
  { q: 'Can I take live payments?', a: <>Not yet. Melyqra Pay is in sandbox preview, so payments use the Safaricom sandbox and no real money moves.</> },
  { q: 'How do I integrate checkout on my website?', a: <>Create an API key in the dashboard, then follow the <a href={DOCS_URL} target="_blank" rel="noopener noreferrer">API and checkout guide</a>. Always confirm payments with the signed webhook, not a browser redirect.</> },
  { q: 'How do I delete my account?', a: <>Sign in, open <b>Settings</b> and choose <b>Delete account</b>. If you own a workspace with other members, make another member an owner or remove them first. See the <Link to="/privacy">privacy policy</Link> for what is kept.</> },
]

export function SupportPage() {
  usePageMeta({ title: 'Support', path: '/support', description: 'Get help with Melyqra Pay: contact support, reset your password, fix sign-in problems and find the API and checkout guide.' })
  return <DocShell kicker="HELP" title="Support" intro={<p>We’re a small team in Nairobi. Most questions are answered below; if not, email us and we will get back to you.</p>}>
    <div className="support-grid">
      <section className="support-card primary">
        <h2>Email support</h2>
        <p><Mail subject="Support request" /></p>
        <p className="support-note">We aim to reply within two working days (Monday to Friday, East Africa Time).</p>
        <a className="cta-primary" href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Support request')}`}>Email us</a>
      </section>
      <section className="support-card">
        <h2>Help us help you</h2>
        <ul>
          <li>The email address on your account</li>
          <li>Your workspace name</li>
          <li>The payment ID shown in Transactions, or the time it happened</li>
          <li>A screenshot of any error message</li>
        </ul>
        <p className="support-warning"><b>Never send</b> your password, API keys, Daraja passkey, webhook secret or M-Pesa PIN. We will never ask for them.</p>
      </section>
    </div>

    <h2 id="self-service">Quick links</h2>
    <ul className="support-links">
      <li><Link to="/forgot-password">Reset your password</Link></li>
      <li><Link to="/sign-in">Sign in to your dashboard</Link></li>
      <li><a href={DOCS_URL} target="_blank" rel="noopener noreferrer">API and checkout guide</a></li>
      <li><Link to="/privacy">Privacy policy</Link> and <Link to="/terms">terms of service</Link></li>
    </ul>

    <h2 id="faq">Common questions</h2>
    <div className="faq-list">
      {SUPPORT_TOPICS.map((topic) => <details key={topic.q} className="faq-item support-faq"><summary>{topic.q}</summary><p>{topic.a}</p></details>)}
    </div>

    <h2 id="security">Report a security issue</h2>
    <p>Email <Mail subject="Security report" /> with “Security report” in the subject and steps to reproduce. Please give us a reasonable time to fix the issue before sharing it publicly. Do not access other people’s data while testing.</p>
  </DocShell>
}

export function AccountDeletedPage() {
  usePageMeta({ title: 'Account deleted', index: false })
  return <DocShell kicker="ACCOUNT" title="Your account has been deleted" intro={<p>Your login, sessions and workspace access have been removed. Thank you for trying Melyqra Pay.</p>}>
    <p>Payment records that Kenyan law requires us to keep are retained as described in the <Link to="/privacy">privacy policy</Link>. They are no longer connected to a login.</p>
    <p>Changed your mind? You can <Link to="/sign-up">create a new account</Link> at any time. Questions: <Mail subject="Account deletion" />.</p>
    <p><Link to="/" className="cta-primary">Back to home</Link></p>
  </DocShell>
}

export function NotFoundPage() {
  const { path } = useLocation()
  const { session } = useAuth()
  usePageMeta({ title: 'Page not found', index: false })
  return <DocShell kicker="ERROR 404" title="We can’t find that page" intro={<p>The address <code className="doc-path">{path.slice(0, 80)}</code> doesn’t exist. It may have moved, or the link may be mistyped.</p>}>
    <div className="notfound-actions">
      <Link to="/" className="cta-primary">Go to the home page</Link>
      {session ? <Link to="/app" className="cta-outline">Open your dashboard</Link> : <Link to="/sign-in" className="cta-outline">Sign in</Link>}
    </div>
    <h2>Looking for something?</h2>
    <ul className="support-links">
      <li><Link to="/sign-up">Create a merchant account</Link></li>
      <li><Link to="/forgot-password">Reset your password</Link></li>
      <li><Link to="/support">Help and support</Link></li>
      <li><a href={DOCS_URL} target="_blank" rel="noopener noreferrer">API and checkout guide</a></li>
    </ul>
    <p>If you followed a link from our site, please <Mail subject={`Broken link: ${path.slice(0, 80)}`}>tell us about the broken link</Mail>.</p>
  </DocShell>
}
