export function buildDailyActivity(payments, now = new Date(), days = 14) {
  const windowDays = Number.isInteger(days) ? Math.min(30, Math.max(1, days)) : 14
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - windowDays + 1)

  const buckets = new Map()
  for (let offset = 0; offset < windowDays; offset += 1) {
    const date = new Date(start)
    date.setUTCDate(start.getUTCDate() + offset)
    const key = date.toISOString().slice(0, 10)
    buckets.set(key, { date: key, count: 0, successfulAmount: 0 })
  }

  for (const payment of payments) {
    const timestamp = new Date(payment.created_at)
    if (!Number.isFinite(timestamp.getTime())) continue
    const bucket = buckets.get(timestamp.toISOString().slice(0, 10))
    if (!bucket) continue
    bucket.count += 1
    if (payment.status === 'succeeded' && Number.isFinite(payment.amount)) {
      bucket.successfulAmount += payment.amount
    }
  }

  return [...buckets.values()]
}
