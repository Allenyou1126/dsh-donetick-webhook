import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { apply } from '../src/index.js'
import { signDonetick } from '../src/signature.js'

const NOW_MS = Math.floor(Date.now() / 1000) * 1000
const NOW_SECONDS = String(NOW_MS / 1000)
const SECRET = 's3cret'
const BODY = JSON.stringify({ type: 'task.reminder', data: { id: 42, name: 'Water plants' } })

function mount() {
  const routes = []
  const agent = {
    session: { id: 'session-target' },
    delivered: undefined,
    followup(message) { agent.delivered = message },
  }
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(callback) { callback(); return () => {} },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    sessions: { flush: async () => true },
    get(name) {
      if (name === 'sessionController') return { resolveAgent: async () => ({ agent }) }
      if (name === 'workspaceRegistry') return { archivedSessionIds: [] }
      return undefined
    },
  }
  apply(ctx, { path: '/webhook/donetick', signingSecret: SECRET, sessionId: 'session-target' })
  return { route: routes[0], agent }
}

async function withServer(run) {
  const { route, agent } = mount()
  const server = createServer(route.handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  try {
    await run({ origin, agent })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('a signed Donetick delivery reaches a user message and the Session flush barrier', async () => {
  await withServer(async ({ origin, agent }) => {
    const response = await fetch(`${origin}/webhook/donetick`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-donetick-signature': signDonetick(SECRET, NOW_SECONDS, Buffer.from(BODY)),
        'x-donetick-timestamp': NOW_SECONDS,
        'x-donetick-delivery': 'e2e-1',
      },
      body: BODY,
    })
    assert.equal(response.status, 202)
    assert.equal(agent.delivered.role, 'user')
    assert.deepEqual(agent.delivered.source, { kind: 'webhook', provider: 'donetick' })
    const text = agent.delivered.content[0].text
    assert.match(text, /^\[DONETICK WEBHOOK\]/)
    assert.match(text, /event: "task.reminder"/)
    assert.match(text, /Water plants/)
  })
})

test('the wiring rejects a forged delivery before touching the Agent', async () => {
  await withServer(async ({ origin, agent }) => {
    const response = await fetch(`${origin}/webhook/donetick`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-donetick-signature': signDonetick('wrong', NOW_SECONDS, Buffer.from(BODY)),
        'x-donetick-timestamp': NOW_SECONDS,
      },
      body: BODY,
    })
    assert.equal(response.status, 401)
    assert.equal(agent.delivered, undefined)
  })
})
