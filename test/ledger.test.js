import assert from 'node:assert/strict'
import test from 'node:test'
import { DeliveryLedger } from '../src/ledger.js'

test('the ledger admits one delivery and reports a completed duplicate', () => {
  const ledger = new DeliveryLedger({ ttlMs: 60_000, now: () => 1000 })
  assert.equal(ledger.begin('d1').state, 'new')
  ledger.commit('d1', { messageId: 'm1' })
  assert.equal(ledger.begin('d1').state, 'duplicate')
})

test('a concurrent copy shares the running outcome instead of failing', async () => {
  const ledger = new DeliveryLedger({ ttlMs: 60_000, now: () => 1000 })
  assert.equal(ledger.begin('d1').state, 'new')
  const waiting = ledger.begin('d1')
  assert.equal(waiting.state, 'in-progress')
  ledger.commit('d1', { messageId: 'm1' })
  assert.deepEqual(await waiting.settled, { ok: true, value: { messageId: 'm1' } })
})

test('a failed claim releases waiters with the same failure', async () => {
  const ledger = new DeliveryLedger({ ttlMs: 60_000, now: () => 1000 })
  assert.equal(ledger.begin('d1').state, 'new')
  const waiting = ledger.begin('d1')
  const failure = Object.assign(new Error('nope'), { status: 500, code: 'injection-failed' })
  ledger.release('d1', failure)
  assert.deepEqual(await waiting.settled, { ok: false, error: failure })
  assert.equal(ledger.begin('d1').state, 'new')
})

test('the window expires', () => {
  let now = 1000
  const ledger = new DeliveryLedger({ ttlMs: 5000, now: () => now })
  assert.equal(ledger.begin('d1').state, 'new')
  ledger.commit('d1', undefined)
  assert.equal(ledger.begin('d1').state, 'duplicate')
  now += 5001
  assert.equal(ledger.begin('d1').state, 'new')
})

test('dedupeSeconds=0 disables the guard', () => {
  const ledger = new DeliveryLedger({ ttlMs: 0, now: () => 1000 })
  assert.equal(ledger.enabled, false)
  assert.equal(ledger.begin('d1').state, 'new')
  assert.equal(ledger.begin('d1').state, 'new')
  ledger.commit('d1', undefined)
  assert.equal(ledger.begin('d1').state, 'new')
})
