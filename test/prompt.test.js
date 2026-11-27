import assert from 'node:assert/strict'
import test from 'node:test'
import { boundPayload, renderWebhookPrompt, WEBHOOK_FRAMING_TAG, WEBHOOK_ORIGIN } from '../src/prompt.js'

const AT = '2026-11-27T14:00:00.000Z'

test('renderWebhookPrompt frames the payload like a reminder', () => {
  const prompt = renderWebhookPrompt({
    event: 'task.completed',
    deliveryId: 'delivery-1',
    rawBody: Buffer.from('{"type":"task.completed","data":{"id":7}}'),
    receivedAt: AT,
    maxPromptChars: 60000,
  })
  const lines = prompt.split('\n')
  assert.equal(lines[0], WEBHOOK_FRAMING_TAG)
  assert.equal(lines[1], WEBHOOK_ORIGIN)
  assert.equal(lines[2], 'event: "task.completed"')
  assert.equal(lines[3], 'delivery_id_json: "delivery-1"')
  assert.equal(lines[4], `received_at: "${AT}"`)
  assert.equal(lines[5], 'payload_json: {"type":"task.completed","data":{"id":7}}')
})

test('renderWebhookPrompt marks a bounded payload instead of emitting broken JSON silently', () => {
  const prompt = renderWebhookPrompt({
    event: 'task.created',
    deliveryId: 'delivery-2',
    rawBody: Buffer.from('x'.repeat(50)),
    receivedAt: AT,
    maxPromptChars: 10,
  })
  assert.match(prompt, /^payload_json_prefix: x{10}$/m)
  assert.match(prompt, /^payload_truncated: true$/m)
  assert.match(prompt, /^payload_chars: 50$/m)
  assert.doesNotMatch(prompt, /^payload_json: /m)
})

test('boundPayload leaves short payloads untouched', () => {
  assert.deepEqual(boundPayload('abc', 3), { text: 'abc', truncated: false, chars: 3 })
  assert.deepEqual(boundPayload('abcd', 3), { text: 'abc', truncated: true, chars: 4 })
})
