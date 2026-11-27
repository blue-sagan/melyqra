// Melyqra Pay brand marks. Raster assets live in public/brand/ (generated from
// the master logo; see DESIGN.md → Logo). Use the "light" variants on navy.

type Tone = 'onDark' | 'onLight'

const mark = { onDark: '/brand/melyqra-pay-mark-light.png', onLight: '/brand/melyqra-pay-mark.png' }
const logo = { onDark: '/brand/melyqra-pay-logo-light.png', onLight: '/brand/melyqra-pay-logo.png' }

/** Horizontal lockup: square mark + "Melyqra Pay" wordmark (+ optional tagline). */
export function BrandLockup({ tone = 'onDark', tagline = false, size = 'md' }: { tone?: Tone; tagline?: boolean; size?: 'sm' | 'md' }) {
  const px = size === 'sm' ? 30 : 38
  return <span className={`brand-lockup ${size} ${tone === 'onDark' ? 'on-dark' : 'on-light'}`}>
    <img className="brand-lockup-mark" src={mark[tone]} width={px} height={px} alt="" decoding="async" />
    <span className="brand-lockup-name">
      <span>Melyqra <em>Pay</em></span>
      {tagline && <small>M-PESA PAYMENT INFRASTRUCTURE</small>}
    </span>
  </span>
}

/** Full stacked logo (mark above the "Melyqra Pay" wordmark). */
export function BrandLogo({ tone = 'onLight', width = 140, className = '' }: { tone?: Tone; width?: number; className?: string }) {
  // Master artwork is 420×435.
  return <img className={`brand-logo ${className}`.trim()} src={logo[tone]} width={width} height={Math.round(width * 435 / 420)} alt="Melyqra Pay" decoding="async" />
}
