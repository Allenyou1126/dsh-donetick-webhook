import assert from 'node:assert/strict'
import test from 'node:test'
import { DeliveryError, injectIntoSession } from '../src/delivery.js'

function makeContext({
  controller = { resolveAgent: async () => ({ agent: makeAgent() }) },
  archived = [],
  flush = async () => true,
  registry = true,
  sessions = true,
} = {}) {
  return {
    get(name) {
      if (name === 'sessionController') return controller
      if (name === 'workspaceRegistry') return registry ? { archivedSessionIds: archived } : undefined
      return undefined
    },
    sessions: sessions ? { flush } : undefined,
  }
}

function makeAgent(overrides = {}) {
  const agent = {
    session: { id: 'session-target' },
    delivered: undefined,
    followup(message) {
      agent.delivered = message
    },
    ...overrides,
  }
  return agent
}

test('injectIntoSession resolves the Session, enqueues a sourced user message, and flushes', async () => {
  const agent = makeAgent()
  let flushedWith
  const ctx = makeContext({
    controller: { resolveAgent: async () => ({ agent }) },
    flush: async (session) => {
      flushedWith = session
      return true
    },
  })
  const receipt = await injectIntoSession({ ctx, sessionId: 'session-target', text: 'hello', logger: { info() {} } })
  assert.match(receipt.messageId, /[A-Za-z0-9-]{8,}/u)
  assert.equal(flushedWith, agent.session)
  assert.equal(agent.delivered.role, 'user')
  assert.deepEqual(agent.delivered.source, { kind: 'webhook', provider: 'donetick' })
  assert.deepEqual(agent.delivered.content, [{ type: 'text', text: 'hello' }])
})

test('an archived target is refused before resolving an Agent', async () => {
  let resolved = 0
  const ctx = makeContext({
    archived: ['session-target'],
    controller: { resolveAgent: async () => { resolved += 1; return { agent: makeAgent() } } },
  })
  await assert.rejects(injectIntoSession({ ctx, sessionId: 'session-target', text: 'x' }), (error) => {
    assert.equal(error instanceof DeliveryError, true)
    assert.equal(error.status, 409)
    assert.equal(error.code, 'session-archived')
    return true
  })
  assert.equal(resolved, 0)
})

test('a missing Session controller answers 503', async () => {
  const ctx = makeContext({ controller: null })
  await assert.rejects(injectIntoSession({ ctx, sessionId: 'session-target', text: 'x' }), (error) => {
    assert.equal(error.status, 503)
    assert.equal(error.code, 'session-controller-unavailable')
    return true
  })
})

test('a not-found resolution answers 404', async () => {
  const ctx = makeContext({
    controller: { resolveAgent: async () => ({ error: { code: 'session/not-found', message: 'gone' } }) },
  })
  await assert.rejects(injectIntoSession({ ctx, sessionId: 'session-target', text: 'x' }), (error) => {
    assert.equal(error.status, 404)
    assert.equal(error.code, 'session/not-found')
    return true
  })
})

test('a refused persistence acknowledgement answers 500', async () => {
  const ctx = makeContext({ flush: async () => false })
  await assert.rejects(injectIntoSession({ ctx, sessionId: 'session-target', text: 'x' }), (error) => {
    assert.equal(error.status, 500)
    assert.equal(error.code, 'session-flush-failed')
    return true
  })
})

test('a throw from followup becomes a stable delivery error', async () => {
  const agent = makeAgent({ followup() { throw new Error('disposed') } })
  const ctx = makeContext({ controller: { resolveAgent: async () => ({ agent }) } })
  await assert.rejects(injectIntoSession({ ctx, sessionId: 'session-target', text: 'x' }), (error) => {
    assert.equal(error.status, 500)
    assert.equal(error.code, 'session-followup-failed')
    return true
  })
})
