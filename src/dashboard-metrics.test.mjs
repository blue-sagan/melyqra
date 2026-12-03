import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDailyActivity } from './lib/dashboard-metrics.mjs'

const referenceDate = new Date('2026-12-03T12:00:00.000Z')

test('daily activity covers an ordered 14-day window and ignores older or invalid records', () => {
  const activity = buildDailyActivity([
    { amount: 450, status: 'succeeded', created_at: '2026-12-03T08:15:00.000Z' },
    { amount: 100, status: 'pending', created_at: '2026-12-03T09:15:00.000Z' },
    { amount: 50, status: 'failed', created_at: '2026-12-03T10:15:00.000Z' },
    { amount: 250, status: 'succeeded', created_at: '2026-12-02T10:15:00.000Z' },
    { amount: 900, status: 'succeeded', created_at: '2026-11-19T10:15:00.000Z' },
    { amount: 700, status: 'succeeded', created_at: 'not-a-date' },
  ], referenceDate)

  assert.equal(activity.length, 14)
  assert.equal(activity[0].date, '2026-11-20')
  assert.equal(activity[13].date, '2026-12-03')
  assert.deepEqual(activity[12], { date: '2026-12-02', count: 1, successfulAmount: 250 })
  assert.deepEqual(activity[13], { date: '2026-12-03', count: 3, successfulAmount: 450 })
})

test('daily activity keeps every payment in the count but only succeeded amounts in volume', () => {
  const activity = buildDailyActivity([
    { amount: 300, status: 'succeeded', created_at: '2026-12-03T08:00:00.000Z' },
    { amount: 200, status: 'pending', created_at: '2026-12-03T09:00:00.000Z' },
    { amount: 100, status: 'failed', created_at: '2026-12-03T10:00:00.000Z' },
  ], referenceDate)

  assert.deepEqual(activity[13], { date: '2026-12-03', count: 3, successfulAmount: 300 })
})

test('daily activity returns empty zero-value buckets when no payments exist', () => {
  const activity = buildDailyActivity([], referenceDate, 7)

  assert.equal(activity.length, 7)
  assert.ok(activity.every((day) => day.count === 0 && day.successfulAmount === 0))
})
