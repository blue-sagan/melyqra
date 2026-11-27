import assert from 'node:assert/strict'
import test from 'node:test'
import { csvCell, maskPhone, toPaymentsCsv, validateExportRange, EXPORT_COLUMNS } from '../supabase/functions/_shared/csv-export.mjs'

test('range: both dates required, max 31 days inclusive, real calendar dates only', () => {
  assert.deepEqual(validateExportRange(null, '2026-11-01'), { ok: false, error: 'date_range_required' })
  assert.deepEqual(validateExportRange('2026-11-01', null), { ok: false, error: 'date_range_required' })
  assert.deepEqual(validateExportRange('2026-11-01', '2026-12-01'), { ok: true, from: '2026-11-01', to: '2026-12-01' })
  assert.deepEqual(validateExportRange('2026-11-01', '2026-12-02'), { ok: false, error: 'range_too_large' })
  assert.deepEqual(validateExportRange('2026-11-05', '2026-11-04'), { ok: false, error: 'invalid_date_range' })
  assert.deepEqual(validateExportRange('2026-02-31', '2026-03-01'), { ok: false, error: 'invalid_date_range' })
  assert.deepEqual(validateExportRange('26-11-01', '2026-11-02'), { ok: false, error: 'invalid_date_range' })
})

test('phone numbers are masked', () => {
  assert.equal(maskPhone('254712345678'), '2547****678')
  assert.equal(maskPhone('+254 712 345 678'), '2547****678')
  assert.equal(maskPhone('12345'), '****')
  assert.equal(maskPhone(null), '')
})

test('cells are escaped and formula-injection safe', () => {
  assert.equal(csvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`)
  assert.equal(csvCell('+254'), "'+254")
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)")
  assert.equal(csvCell('-15'), '-15')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell(1500), '1500')
  assert.equal(csvCell(undefined), '')
})

test('csv has a fixed header even when empty, and masks phone column', () => {
  assert.equal(toPaymentsCsv([]), EXPORT_COLUMNS.join(',') + '\r\n')
  const csv = toPaymentsCsv([{ id: 'p1', phone: '254712345678', merchant_reference: '=1+1', amount: 100 }])
  const [, row] = csv.trim().split('\r\n')
  assert.match(row, /^p1,/)
  assert.ok(row.includes('2547****678'))
  assert.ok(!row.includes('254712345678'))
  assert.ok(row.includes("'=1+1"))
})
