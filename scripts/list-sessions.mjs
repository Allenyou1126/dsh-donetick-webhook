#!/usr/bin/env node
/**
 * List DeepSeek Harness Sessions with the ids the webhook path needs.
 *
 * Reads DSH's own projection cache for titles and scans the session directory
 * for ids that have not been projected yet. No network or DSH process access.
 *
 * Usage:
 *   node scripts/list-sessions.mjs
 *   node scripts/list-sessions.mjs --json
 *   DSH_HOME=/custom/.dsh node scripts/list-sessions.mjs
 */
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const JSON_OUTPUT = process.argv.includes('--json')
const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const CACHE = join(HOME, 'storages', 'session_projcache', 'sessions')
const SESSIONS = join(HOME, 'sessions')

/** @type {Map<string, { id: string, title: string, cwd: string }>} */
const rows = new Map()

function text(value, max = 120) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/gu, ' ').trim().slice(0, max)
}

function readProjection(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const record = parsed?.record
    const title = text(record?.rows?.title?.val ?? record?.rows?.titleInput?.val)
    const cwd = text(record?.identity?.cwd, 200)
    const id = file.split(/[\\/]/u).pop().replace(/\.json$/u, '')
    if (/^[A-Za-z0-9._:-]{8,}$/u.test(id)) rows.set(id, { id, title, cwd })
  } catch {
    // A partial or old projection must not hide the other Sessions.
  }
}

try {
  for (const name of readdirSync(CACHE)) {
    if (name.endsWith('.json')) readProjection(join(CACHE, name))
  }
} catch {
  // No projection cache yet: the directory scan below still lists ids.
}

try {
  for (const cwdDir of readdirSync(SESSIONS, { withFileTypes: true })) {
    if (!cwdDir.isDirectory()) continue
    const dir = join(SESSIONS, cwdDir.name)
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[A-Za-z0-9._:-]{8,}$/u.test(entry.name)) continue
      if (!rows.has(entry.name)) rows.set(entry.name, { id: entry.name, title: '', cwd: '' })
    }
  }
} catch {
  // A Host without the default session directory still gets the cache rows.
}

const ordered = [...rows.values()].sort((a, b) => {
  const byTitle = a.title.localeCompare(b.title)
  return byTitle !== 0 ? byTitle : a.id.localeCompare(b.id)
})

if (JSON_OUTPUT) {
  console.log(JSON.stringify(ordered, null, 2))
} else {
  console.log('SESSION ID\tCWD\tTITLE')
  for (const row of ordered) console.log(`${row.id}\t${row.cwd || '-'}\t${row.title || '(untitled)'}`)
}
