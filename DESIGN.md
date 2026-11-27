# Melyqra Pay merchant portal design

## Subject and page job

This is a merchant operations dashboard for Kenyan businesses. Its first job is to show the latest authorized payment records and their provider-reported status without implying that Melyqra holds funds or that the preview is processing live payments.

## Tokens

| Role | Value | Use |
|---|---|---|
| Ledger navy | `#0B1A3D` (`--navy`) | Navigation rail, primary actions, PWA theme colour |
| Raised navy | `#132548` (`--navy-raised`) | Selected workspace and hover surfaces |
| Brand navy | `#011E57` (`--brand-navy`) | Logo wordmark, headings in email templates |
| Pay green | `#2BB457` (`--accent`) | Brand accent and important navigation state, on navy |
| Pay green ink | `#13803F` (`--accent-ink`) | Accent text and links on white (AA contrast) |
| Green wash | `#E9F6ED` (`--accent-soft`) | Accent backgrounds, focus halos |
| Paper | `#F6F7F9` | Work area background |
| Soft white | `#FFFFFF` | Cards and table surface |
| Ink | `#19263A` | Main text and figures |
| Muted slate | `#84909E` | Supporting labels and metadata |
| Emerald | `#4E946A` | Provider-confirmed success |
| Clay red | `#BD6962` | Provider-reported failure |

## Type and layout

- Display and figures: Manrope Variable, with a system sans-serif fallback.
- Reading and controls: DM Sans Variable, with a system sans-serif fallback.
- Payment IDs: system monospace to make references easy to scan and copy.
- Desktop: persistent narrow navy rail, quiet white header, broad ledger table, and four compact metric cards.
- Small screens: collapse the rail into a compact brand header, preserve horizontal table scrolling, and place summary cards in a two-column grid.

## Signature

Use Pay green as a restrained ledger rule: it marks the active workspace and important actions. Payment outcomes keep their own colours (Emerald success, Clay red failure, amber pending) and always carry a text label, so the brand accent is never the only signal of a successful payment. The table and its explicit record coverage are the visual focus; no fictional revenue chart or balance is shown.

## Logo

Source: "Melyqra Pay" fintech logo (navy wordmark, green M-Pesa-style mark). Exported assets:

| File | Use |
|---|---|
| `public/brand/melyqra-pay-logo.png` | Full stacked logo on white/paper (auth panel on light, setup screens) |
| `public/brand/melyqra-pay-logo-light.png` | Same with a white wordmark, for navy surfaces (auth aside, offline page, OG card) |
| `public/brand/melyqra-pay-mark.png` / `-mark-light.png` | Square mark, 256 px, used in `BrandLockup` next to the text wordmark |
| `public/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | PWA icons (mark on white; maskable keeps the mark inside the 80% safe zone) |
| `public/favicon.ico`, `public/icons/favicon-32.png`, `public/apple-touch-icon.png` | Browser and iOS home-screen icons |
| `public/og-image.jpg` | 1200×630 social card |

Rules: use `BrandLockup` (mark + "Melyqra *Pay*") in navigation and footers, `BrandLogo` for the full stacked logo. Pick the `onDark` tone on navy and `onLight` on white. Keep clear space of at least half the mark's height, and never recolour, stretch or add effects to the logo.

## App description

Accept M-Pesa payments with STK Push, verified payment status, signed webhooks, refunds and settlements: one secure dashboard for Kenyan businesses.

Used verbatim in the manifest, `<meta name="description">`, the landing footer and the README.
