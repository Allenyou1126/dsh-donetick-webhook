import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ConfigError,
  DEBUG_ENV,
  DEFAULT_PATH,
  normalizePath,
  normalizeSessionId,
  resolveConfig,
} from '../src/config.js'

const EMPTY_ENV = {}

test('resolveConfig applies safe defaults', () => {
  const config = resolveConfig({}, EMPTY_ENV)
  assert.equal(config.path, DEFAULT_PATH)
  assert.equal(config.sessionId, '')
  assert.equal(config.secret, '')
  assert.equal(config.secretSource, 'none')
  assert.equal(config.toleranceSeconds, 300)
  assert.equal(config.maxBodyBytes, 1024 * 1024)
  assert.equal(config.dedupeSeconds, 600)
  assert.equal(config.debug, false)
})

test('debug turns on from config or the environment variable', () => {
  assert.equal(resolveConfig({ debug: true }, EMPTY_ENV).debug, true)
  assert.equal(resolveConfig({}, { [DEBUG_ENV]: '1' }).debug, true)
  assert.equal(resolveConfig({}, { [DEBUG_ENV]: 'true' }).debug, true)
  assert.equal(resolveConfig({}, { [DEBUG_ENV]: '0' }).debug, false)
  assert.equal(resolveConfig({ debug: false }, { [DEBUG_ENV]: 'yes' }).debug, true)
})

test('environment variables fill only empty config values', () => {
  const env = {
    DSH_DONETICK_WEBHOOK_SECRET: 'from-env',
    DSH_DONETICK_WEBHOOK_SESSION: 'session-env',
    DSH_DONETICK_WEBHOOK_PATH: '/hooks/env',
  }
  const resolved = resolveConfig({ path: '/hooks/config', sessionId: 'session-config', signingSecret: 'inline' }, env)
  assert.equal(resolved.path, '/hooks/config')
  assert.equal(resolved.sessionId, 'session-config')
  assert.equal(resolved.secret, 'inline')
  assert.equal(resolved.secretSource, 'config')

  const fallback = resolveConfig({}, env)
  assert.equal(fallback.path, '/hooks/env')
  assert.equal(fallback.sessionId, 'session-env')
  assert.equal(fallback.secret, 'from-env')
  assert.equal(fallback.secretSource, 'env')
})

test('secrets are used verbatim, including surrounding whitespace', () => {
  const config = resolveConfig({ signingSecret: '  keep me  ' }, EMPTY_ENV)
  assert.equal(config.secret, '  keep me  ')
})

test('an invalid numeric field fails activation with an actionable message', () => {
  assert.throws(() => resolveConfig({ toleranceSeconds: -1 }, EMPTY_ENV), ConfigError)
  assert.throws(() => resolveConfig({ maxBodyBytes: 10 }, EMPTY_ENV), ConfigError)
  assert.throws(() => resolveConfig({ dedupeSeconds: 1.5 }, EMPTY_ENV), ConfigError)
})

test('normalizePath rejects unusable routes', () => {
  for (const value of ['/', '/x/', '/x?y=1', '/x#y', '/x y', '/api/hook', '/钩子', '/x%20y']) {
    assert.throws(() => normalizePath(value), ConfigError, value)
  }
  assert.equal(normalizePath('/webhook/one'), '/webhook/one')
})

test('the schema rejects out-of-range values at activation', async () => {
  const { Config } = await import('../src/config.js')
  assert.throws(() => Config({ maxBodyBytes: 1 }), /expected number >= 1024/u)
  assert.throws(() => Config({ toleranceSeconds: 90_000 }), /expected number <= 86400/u)
  assert.throws(() => Config({ signingSecretEnv: 'bad name' }), /match regexp/u)
})

test('normalizeSessionId rejects characters that cannot ride a path segment', () => {
  assert.equal(normalizeSessionId(' session-abc '), 'session-abc')
  assert.equal(normalizeSessionId(''), '')
  assert.throws(() => normalizeSessionId('a/b'), ConfigError)
  assert.throws(() => normalizeSessionId('a b'), ConfigError)
})
