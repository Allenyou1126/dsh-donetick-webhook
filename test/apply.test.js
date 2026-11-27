import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../src/index.js'

function makeContext() {
  const routes = []
  const disposers = []
  const logs = []
  const ctx = {
    logger: {
      info(message) { logs.push(['info', message]) },
      warn(message) { logs.push(['warn', message]) },
    },
    effect(callback) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    sessions: {},
    get() { return undefined },
  }
  return { ctx, routes, disposers, logs }
}

test('apply registers one anonymous prefix route and logs the target surface', () => {
  const { ctx, routes, logs } = makeContext()
  apply(ctx, { path: '/webhook/test', signingSecret: 'secret', sessionId: 'session-a' })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/webhook/test')
  assert.equal(routes[0].auth, 'anonymous')
  assert.equal(typeof routes[0].handler, 'function')
  assert.equal(logs.some(([level]) => level === 'info'), true)
})

test('apply warns when the route has no signing secret', () => {
  const { ctx, logs } = makeContext()
  apply(ctx, { path: '/webhook/test', signingSecret: '' })
  assert.equal(logs.some(([level, message]) => level === 'warn' && message.includes('unauthenticated')), true)
})

test('apply refuses an invalid path at activation', () => {
  const { ctx } = makeContext()
  assert.throws(() => apply(ctx, { path: '/bad path' }), /path must be printable ASCII/u)
})
