import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('list-sessions reads titles from the projection cache and ids from the session store', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-donetick-webhook-'))
  try {
    const cache = join(root, 'storages', 'session_projcache', 'sessions')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'session-aaaaaaaa-1111-2222-3333-444444444444.json'), JSON.stringify({
      record: {
        identity: { cwd: '/tmp/project-one' },
        rows: { title: { val: 'Deploy check' } },
      },
    }))
    mkdirSync(join(root, 'sessions', '--tmp--', 'session-bbbbbbbb-1111-2222-3333-444444444444'), { recursive: true })

    const output = execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'list-sessions.mjs'), '--json'], {
      env: { ...process.env, DSH_HOME: root },
      encoding: 'utf8',
    })
    const rows = JSON.parse(output)
    const byId = new Map(rows.map((row) => [row.id, row]))
    assert.equal(byId.get('session-aaaaaaaa-1111-2222-3333-444444444444').title, 'Deploy check')
    assert.equal(byId.get('session-aaaaaaaa-1111-2222-3333-444444444444').cwd, '/tmp/project-one')
    assert.equal(byId.get('session-bbbbbbbb-1111-2222-3333-444444444444').title, '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
