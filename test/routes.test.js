import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { resolveConfig } from '../src/config.js'
import { DeliveryLedger } from '../src/ledger.js'
import { createWebhookHandler } from '../src/routes.js'
import { signDonetick } from '../src/signature.js'

const NOW_MS = 1_764_600_000_000
const NOW_SECONDS = '1764600000'
const SECRET = 's3cret'
const BODY = JSON.stringify({ type: 'task.completed', timestamp: '2026-11-27T00:00:00Z', data: { id: 7 } })

function signedHeaders(body = BODY, timestamp = NOW_SECONDS, delivery = 'delivery-1') {
  return {
    'content-type': 'application/json',
    'x-donetick-signature': signDonetick(SECRET, timestamp, Buffer.from(body)),
    'x-donetick-timestamp': timestamp,
    'x-donetick-delivery': delivery,
    'x-donetick-event': 'task.completed',
  }
}

async function startServer(overrides = {}, hooks = {}) {
  const calls = []
  const logs = []
  const logger = hooks.logger ?? {
    info(message) { logs.push(message) },
    warn(message) { logs.push(message) },
  }
  const config = resolveConfig({ path: '/webhook/donetick', signingSecret: SECRET, ...overrides }, {})
  const handler = createWebhookHandler({
    config,
    ledger: new DeliveryLedger({ ttlMs: 600_000, now: () => NOW_MS }),
    inject: hooks.inject ?? (async (sessionId, text) => {
      calls.push({ sessionId, text })
      return { messageId: 'message-1' }
    }),
    logger,
    now: () => NOW_MS,
  })
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  return {
    origin,
    calls,
    logs,
    config,
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

test('GET reports health without revealing the secret', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.origin}/webhook/donetick`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.signature, true)
    assert.equal(body.path, '/webhook/donetick')
    assert.equal(body.toleranceSeconds, 300)
    assert.equal('secret' in body, false)
  } finally {
    await server.close()
  }
})

test('debug emits exactly one metadata-only line per received POST', async () => {
  const server = await startServer({ debug: true })
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(response.status, 202)
    const debugLines = server.logs.filter((line) => line.includes('dsh-donetick-webhook[debug]:'))
    assert.equal(debugLines.length, 1)
    const line = debugLines[0]
    assert.equal(line.includes('\n'), false)
    assert.match(line, /received POST/u)
    assert.match(line, /path=\/webhook\/donetick\/session-target/u)
    assert.match(line, /session=session-target/u)
    assert.match(line, /delivery=delivery-1/u)
    assert.match(line, /event=task\.completed/u)
    assert.match(line, /bytes=\d+/u)
    assert.match(line, /remote=/u)
    assert.match(line, /signature=on/u)
    assert.equal(line.includes('"data"'), false)
    assert.equal(line.includes(SECRET), false)
  } finally {
    await server.close()
  }
})

test('debug stays silent when the switch is off', async () => {
  const server = await startServer()
  try {
    await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(server.logs.some((line) => line.includes('[debug]:')), false)
  } finally {
    await server.close()
  }
})

test('debug still logs one line for a rejected signature', async () => {
  const server = await startServer({ debug: true })
  try {
    await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-donetick-signature': `t=${NOW_SECONDS},v1=${'0'.repeat(64)}`,
        'x-donetick-delivery': 'rejected-1',
      },
      body: BODY,
    })
    const debugLines = server.logs.filter((line) => line.includes('[debug]:'))
    assert.equal(debugLines.length, 1)
    assert.match(debugLines[0], /delivery=rejected-1/u)
  } finally {
    await server.close()
  }
})

test('a signed POST injects into the path Session and answers 202', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(response.status, 202)
    const payload = await response.json()
    assert.equal(payload.ok, true)
    assert.equal(payload.event, 'task.completed')
    assert.equal(payload.sessionId, 'session-target')
    assert.equal(payload.messageId, 'message-1')
    assert.equal(server.calls.length, 1)
    assert.equal(server.calls[0].sessionId, 'session-target')
    assert.match(server.calls[0].text, /^\[DONETICK WEBHOOK\]/)
    assert.match(server.calls[0].text, /payload_json: \{/)
  } finally {
    await server.close()
  }
})

test('the configured default Session is used when the URL has no suffix', async () => {
  const server = await startServer({ sessionId: 'session-default' })
  try {
    const response = await fetch(`${server.origin}/webhook/donetick`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(response.status, 202)
    assert.equal(server.calls[0].sessionId, 'session-default')
  } finally {
    await server.close()
  }
})

test('the same delivery id is injected once', async () => {
  const server = await startServer()
  try {
    const first = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(first.status, 202)
    const second = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(second.status, 202)
    assert.equal((await second.json()).duplicate, true)
    assert.equal(server.calls.length, 1)
  } finally {
    await server.close()
  }
})

test('a captured signed request cannot be replayed under a new delivery header', async () => {
  const server = await startServer()
  try {
    const first = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(BODY, NOW_SECONDS, 'original-delivery'),
      body: BODY,
    })
    assert.equal(first.status, 202)
    const replay = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(BODY, NOW_SECONDS, 'changed-delivery'),
      body: BODY,
    })
    assert.equal(replay.status, 202)
    assert.equal((await replay.json()).duplicate, true)
    assert.equal(server.calls.length, 1)
  } finally {
    await server.close()
  }
})

test('a concurrent copy waits for the running injection and mirrors success', async () => {
  let startedResolve
  const started = new Promise((resolve) => { startedResolve = resolve })
  let releaseResolve
  const gate = new Promise((resolve) => { releaseResolve = resolve })
  let injections = 0
  const server = await startServer({}, {
    inject: async () => {
      injections += 1
      startedResolve()
      await gate
      return { messageId: 'message-1' }
    },
  })
  try {
    const first = fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(BODY, NOW_SECONDS, 'concurrent-1'),
      body: BODY,
    })
    await started
    const second = fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(BODY, NOW_SECONDS, 'concurrent-2'),
      body: BODY,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseResolve()
    const [one, two] = await Promise.all([first, second])
    assert.equal(one.status, 202)
    assert.equal(two.status, 202)
    assert.equal((await two.json()).duplicate, true)
    assert.equal(injections, 1)
  } finally {
    await server.close()
  }
})

test('a failed signature never reaches the injector', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-donetick-signature': `t=${NOW_SECONDS},v1=${'0'.repeat(64)}` },
      body: BODY,
    })
    assert.equal(response.status, 401)
    assert.equal((await response.json()).error.code, 'signature-mismatch')
    assert.equal(server.calls.length, 0)
  } finally {
    await server.close()
  }
})

test('a missing signature is rejected when a secret is configured', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: BODY,
    })
    assert.equal(response.status, 401)
    assert.equal((await response.json()).error.code, 'missing-signature')
  } finally {
    await server.close()
  }
})

test('an expired signature is rejected', async () => {
  const server = await startServer()
  try {
    const old = String(Number(NOW_SECONDS) - 3600)
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(BODY, old),
      body: BODY,
    })
    assert.equal(response.status, 401)
    assert.equal((await response.json()).error.code, 'timestamp-out-of-window')
  } finally {
    await server.close()
  }
})

test('without a secret unsigned deliveries are accepted', async () => {
  const server = await startServer({ signingSecret: '' })
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-donetick-delivery': 'unsigned-1' },
      body: BODY,
    })
    assert.equal(response.status, 202)
    assert.equal(server.calls.length, 1)
  } finally {
    await server.close()
  }
})

test('an unsigned delivery without a delivery id is refused', async () => {
  const server = await startServer({ signingSecret: '' })
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: BODY,
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, 'missing-delivery-id')
    assert.equal(server.calls.length, 0)
  } finally {
    await server.close()
  }
})

test('a malformed delivery id is refused before injection', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(BODY, NOW_SECONDS, 'bad id with spaces'),
      body: BODY,
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, 'invalid-delivery-id')
    assert.equal(server.calls.length, 0)
  } finally {
    await server.close()
  }
})

test('a missing target Session answers 503', async () => {
  const server = await startServer({ sessionId: '' })
  try {
    const response = await fetch(`${server.origin}/webhook/donetick`, {
      method: 'POST',
      headers: signedHeaders(),
      body: BODY,
    })
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error.code, 'no-target-session')
    assert.equal(server.calls.length, 0)
  } finally {
    await server.close()
  }
})

test('invalid JSON is rejected after authentication', async () => {
  const server = await startServer()
  try {
    const malformed = '{"type":'
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(malformed),
      body: malformed,
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, 'invalid-json')
  } finally {
    await server.close()
  }
})

test('a body without a type is rejected', async () => {
  const server = await startServer()
  try {
    const body = '{"data":1}'
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(body),
      body,
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, 'invalid-event')
  } finally {
    await server.close()
  }
})

test('a non-JSON content type is rejected', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: { ...signedHeaders(), 'content-type': 'text/plain' },
      body: BODY,
    })
    assert.equal(response.status, 415)
  } finally {
    await server.close()
  }
})

test('an oversized body answers 413 without injecting', async () => {
  const server = await startServer({ maxBodyBytes: 1024 })
  try {
    const body = JSON.stringify({ type: 'task.completed', data: 'x'.repeat(4096) })
    const response = await fetch(`${server.origin}/webhook/donetick/session-target`, {
      method: 'POST',
      headers: signedHeaders(body),
      body,
    })
    assert.equal(response.status, 413)
    assert.equal((await response.json()).error.code, 'body-too-large')
    assert.equal(server.calls.length, 0)
  } finally {
    await server.close()
  }
})

test('unsupported methods and unknown paths are refused', async () => {
  const server = await startServer()
  try {
    const put = await fetch(`${server.origin}/webhook/donetick`, { method: 'PUT' })
    assert.equal(put.status, 405)
    const missing = await fetch(`${server.origin}/elsewhere`, { method: 'POST', body: BODY })
    assert.equal(missing.status, 404)
    const nested = await fetch(`${server.origin}/webhook/donetick/a/b`, { method: 'POST', body: BODY })
    assert.equal(nested.status, 404)
    const subpathGet = await fetch(`${server.origin}/webhook/donetick/session-target`)
    assert.equal(subpathGet.status, 404)
  } finally {
    await server.close()
  }
})
