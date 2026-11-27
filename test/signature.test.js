import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseSignature,
  signDonetick,
  verifyDonetickSignature,
} from '../src/signature.js'

const SECRET = 's3cret'
const TIMESTAMP = '1764600000'
const BODY = Buffer.from('{"type":"task.completed"}')
/** Vector confirmed against Donetick's own Sign implementation. */
const V1 = '64d689af9e95785fee1f4a094269ba8895eececbed33b019a97ff0e1e50b34a6'

test('signDonetick matches the Donetick reference vector', () => {
  assert.equal(signDonetick(SECRET, TIMESTAMP, BODY), `t=${TIMESTAMP},v1=${V1}`)
})

test('verifyDonetickSignature accepts a fresh valid delivery', () => {
  const verdict = verifyDonetickSignature({
    secret: SECRET,
    rawBody: BODY,
    signatureHeader: `t=${TIMESTAMP},v1=${V1}`,
    timestampHeader: TIMESTAMP,
    nowMs: Number(TIMESTAMP) * 1000,
  })
  assert.deepEqual(verdict, { ok: true, timestamp: Number(TIMESTAMP) })
})

test('verifyDonetickSignature accepts a missing timestamp header but rejects a mismatched one', () => {
  const base = {
    secret: SECRET,
    rawBody: BODY,
    signatureHeader: `t=${TIMESTAMP},v1=${V1}`,
    nowMs: Number(TIMESTAMP) * 1000,
  }
  assert.equal(verifyDonetickSignature(base).ok, true)
  assert.equal(verifyDonetickSignature({ ...base, timestampHeader: '1764600001' }).code, 'timestamp-mismatch')
})

test('verifyDonetickSignature rejects a tampered body', () => {
  const verdict = verifyDonetickSignature({
    secret: SECRET,
    rawBody: Buffer.from('{"type":"task.completed","extra":1}'),
    signatureHeader: `t=${TIMESTAMP},v1=${V1}`,
    timestampHeader: TIMESTAMP,
    nowMs: Number(TIMESTAMP) * 1000,
  })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.code, 'signature-mismatch')
})

test('verifyDonetickSignature rejects a wrong secret', () => {
  const verdict = verifyDonetickSignature({
    secret: 'other',
    rawBody: BODY,
    signatureHeader: `t=${TIMESTAMP},v1=${V1}`,
    timestampHeader: TIMESTAMP,
    nowMs: Number(TIMESTAMP) * 1000,
  })
  assert.equal(verdict.code, 'signature-mismatch')
})

test('verifyDonetickSignature rejects timestamps outside the window in either direction', () => {
  const base = {
    secret: SECRET,
    rawBody: BODY,
    signatureHeader: `t=${TIMESTAMP},v1=${V1}`,
    timestampHeader: TIMESTAMP,
    toleranceSeconds: 300,
  }
  assert.equal(verifyDonetickSignature({ ...base, nowMs: (Number(TIMESTAMP) + 301) * 1000 }).code, 'timestamp-out-of-window')
  assert.equal(verifyDonetickSignature({ ...base, nowMs: (Number(TIMESTAMP) - 301) * 1000 }).code, 'timestamp-out-of-window')
  assert.equal(verifyDonetickSignature({ ...base, nowMs: (Number(TIMESTAMP) + 300) * 1000 }).ok, true)
})

test('verifyDonetickSignature rejects malformed and missing headers', () => {
  const base = { secret: SECRET, rawBody: BODY, nowMs: Number(TIMESTAMP) * 1000 }
  assert.equal(verifyDonetickSignature(base).code, 'missing-signature')
  assert.equal(verifyDonetickSignature({ ...base, signatureHeader: 'foo=bar' }).code, 'malformed-signature')
  assert.equal(verifyDonetickSignature({ ...base, signatureHeader: 't=,v1=' }).code, 'invalid-timestamp')
  assert.equal(verifyDonetickSignature({ ...base, signatureHeader: `t=${TIMESTAMP},v1=zz` }).code, 'invalid-encoding')
  assert.equal(verifyDonetickSignature({ ...base, signatureHeader: `t=${TIMESTAMP},v1=${'0'.repeat(64)}` }).code, 'signature-mismatch')
})

test('parseSignature tolerates whitespace and extra fields', () => {
  assert.deepEqual(parseSignature('t=1, v1=abc, extra=x'), { timestamp: '1', v1: 'abc' })
  assert.equal(parseSignature(''), undefined)
  assert.equal(parseSignature('t=1'), undefined)
})
