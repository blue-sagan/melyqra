// Pure helpers for the payments CSV export (unit-tested in src/csv-export.test.mjs).

export const EXPORT_COLUMNS = Object.freeze([
  'id', 'created_at', 'status', 'amount', 'currency', 'merchant_reference',
  'account_reference', 'phone', 'mpesa_receipt', 'settlement_id',
])

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_SPAN_DAYS = 31

/** @param {string | null} from @param {string | null} to */
export function validateExportRange(from, to) {
  if (!from || !to) return { ok: false, error: 'date_range_required' }
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) return { ok: false, error: 'invalid_date_range' }
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  // Reject impossible calendar dates such as 2026-02-31 (Date.parse rolls them over).
  if (!Number.isFinite(start) || !Number.isFinite(end)
    || new Date(start).toISOString().slice(0, 10) !== from
    || new Date(end).toISOString().slice(0, 10) !== to) {
    return { ok: false, error: 'invalid_date_range' }
  }
  const spanDays = (end - start) / 86_400_000 + 1
  if (spanDays < 1) return { ok: false, error: 'invalid_date_range' }
  if (spanDays > MAX_SPAN_DAYS) return { ok: false, error: 'range_too_large' }
  return { ok: true, from, to }
}

/** 254712345678 -> 2547****678. Non-numeric/short values are fully masked. */
export function maskPhone(value) {
  if (value === null || value === undefined || value === '') return ''
  const digits = String(value).replace(/\D/g, '')
  if (digits.length < 8) return '****'
  return `${digits.slice(0, 4)}****${digits.slice(-3)}`
}

/**
 * RFC 4180 escaping plus OWASP CSV-injection hardening: cells that a
 * spreadsheet would evaluate (= + - @ tab CR) are prefixed with a quote.
 */
export function csvCell(value) {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** @param {Record<string, unknown>[]} rows */
export function toPaymentsCsv(rows) {
  const lines = [EXPORT_COLUMNS.join(',')]
  for (const row of rows) {
    lines.push(EXPORT_COLUMNS.map((column) => csvCell(column === 'phone' ? maskPhone(row[column]) : row[column])).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}
