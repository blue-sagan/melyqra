# Melyqra merchant portal design

## Subject and page job

This is a merchant operations dashboard for Kenyan businesses. Its first job is to show the latest authorized payment records and their provider-reported status without implying that Melyqra holds funds or that the preview is processing live payments.

## Tokens

| Role | Value | Use |
|---|---|---|
| Ledger navy | `#101B2D` | Navigation rail and primary actions |
| Raised navy | `#17243A` | Selected workspace and hover surfaces |
| Satin gold | `#D4B56F` | Brand accent and important navigation state |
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

Use gold as a restrained ledger rule: it marks the active workspace and important actions, while green and red remain reserved for payment outcomes. The table and its explicit record coverage are the visual focus; no fictional revenue chart or balance is shown.

## Asset note

The supplied brand logo and app icon were not present in the provided attachments or checkout. The UI uses the product name as a text wordmark and a temporary geometric accent; replace the accent with the supplied approved assets when available.
