import test from 'node:test'
import assert from 'node:assert/strict'
import { buildActivationChecklist } from './lib/activation-checklist.mjs'

function step(checklist, id) {
  return checklist.find((item) => item.id === id)
}

test('new merchants see workspace complete and destination setup as the next action', () => {
  const checklist = buildActivationChecklist({ destinationCount: 0 })

  assert.equal(step(checklist, 'workspace').state, 'complete')
  assert.equal(step(checklist, 'destination').state, 'action')
  assert.equal(step(checklist, 'connection').state, 'waiting')
  assert.equal(step(checklist, 'sandbox').state, 'waiting')
  assert.equal(step(checklist, 'live').state, 'blocked')
})

test('connection verification cannot be completed before a collection destination exists', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 0,
    connectionReport: { ok: true, environment: 'sandbox' },
  })

  assert.equal(step(checklist, 'destination').state, 'action')
  assert.equal(step(checklist, 'connection').state, 'waiting')
  assert.equal(step(checklist, 'sandbox').state, 'waiting')
})

test('only a successful sandbox connection check unlocks the sandbox test step', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 1,
    connectionReport: { ok: true, environment: 'sandbox' },
  })

  assert.equal(step(checklist, 'destination').state, 'complete')
  assert.equal(step(checklist, 'connection').state, 'complete')
  assert.equal(step(checklist, 'sandbox').state, 'action')
  assert.match(step(checklist, 'sandbox').detail, /sandbox/i)
})

test('a production environment blocks sandbox testing even when credentials pass', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 1,
    connectionReport: { ok: true, environment: 'production' },
  })

  assert.equal(step(checklist, 'connection').state, 'complete')
  assert.equal(step(checklist, 'sandbox').state, 'blocked')
  assert.match(step(checklist, 'sandbox').detail, /production/i)
  assert.equal(step(checklist, 'live').state, 'blocked')
})

test('a failed production connection check still blocks the sandbox test', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 1,
    connectionReport: { ok: false, environment: 'production' },
  })

  assert.equal(step(checklist, 'connection').state, 'action')
  assert.equal(step(checklist, 'sandbox').state, 'blocked')
})

test('an unsupported gateway environment blocks sandbox testing', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 1,
    connectionReport: { ok: true, environment: 'staging' },
  })

  assert.equal(step(checklist, 'sandbox').state, 'blocked')
})

test('a failed sandbox connection check keeps sandbox testing waiting pending a fix', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 1,
    connectionReport: { ok: false, environment: 'sandbox' },
  })

  assert.equal(step(checklist, 'connection').state, 'action')
  assert.equal(step(checklist, 'sandbox').state, 'waiting')
})

test('a confirmed sandbox test is complete but never changes the live-payment gate', () => {
  const checklist = buildActivationChecklist({
    destinationCount: 1,
    connectionReport: { ok: true, environment: 'sandbox' },
    sandboxPaymentCompleted: true,
  })

  assert.equal(step(checklist, 'sandbox').state, 'complete')
  assert.equal(step(checklist, 'live').state, 'blocked')
  assert.match(step(checklist, 'live').detail, /disabled/i)
})
