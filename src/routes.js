/**
 * HTTP route for one Donetick webhook.
 *
 * Contract:
 *   POST <path>[/<sessionId>]
 *     - optional HMAC-SHA256 authentication when a secret is configured
 *     - 202 after the prompt reaches the target Session's durable inbox
 *   GET/HEAD <path>
 *     - read-only health/configuration facts, never the secret
 *
 * Registered as an anonymous prefix route: Donetick is a server-to-server
 * caller and cannot present the browser trust fence's cookies. That makes the
 * HMAC check the only caller authentication, and an unset secret an explicit
 * "anyone who knows the URL may wake this Session" choice.
 */
import { createHash } from 'node:crypto'
import { renderWebhookPrompt } from './prompt.js'
import {
  DELIVERY_HEADER,
  EVENT_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  headerValue,
  verifyDonetickSignature,
} from './signature.js'

const SESSION_SUFFIX = /^[A-Za-z0-9._:-]{1,160}$/u

/** Thrown internally when the request body exceeds the configured ceiling. */
class BodyTooLargeError extends Error {
  constructor(limit) {
    super(`request body exceeds ${limit} bytes`)
    this.name = 'BodyTooLargeError'
  }
}

function sendJson(res, status, payload, { head = false, headers = {} } = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  })
  res.end(head ? undefined : body)
}

function failure(res, status, code, message, options = {}) {
  sendJson(res, status, { ok: false, error: { code, message } }, options)
}

/** Collapse one untrusted value into a bounded single-line log field. */
function logField(value, max = 160) {
  if (typeof value !== 'string' || value === '') return '-'
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').slice(0, max).trim()
  return cleaned === '' ? '-' : cleaned
}

/**
 * Emit exactly one metadata-only line for a received WebHook POST.
 * Never includes the body, the signing secret, or the derived signature.
 * @param req - Node request.
 * @param pathname - already-parsed request pathname.
 * @param suffix - Session id from the path, or ''.
 * @param config - resolved plugin config.
 * @param logger - optional Host logger.
 */
function logReceived(req, pathname, suffix, config, logger) {
  if (config.debug !== true) return
  const delivery = headerValue(req.headers, DELIVERY_HEADER)
  const event = headerValue(req.headers, EVENT_HEADER)
  const length = headerValue(req.headers, 'content-length')
  const remote = req.socket?.remoteAddress
  const sessionId = suffix !== '' ? suffix : config.sessionId
  logger?.info?.(
    'dsh-donetick-webhook[debug]: received POST'
    + ` path=${logField(pathname)}`
    + ` session=${logField(sessionId)}`
    + ` delivery=${logField(delivery)}`
    + ` event=${logField(event)}`
    + ` bytes=${logField(length)}`
    + ` remote=${logField(remote)}`
    + ` signature=${config.secret === '' ? 'off' : 'on'}`,
  )
}

/**
 * Read a request body without ever buffering more than the configured limit.
 * On overflow the stream is drained so the 413 response can still be written.
 * @param req - Node request.
 * @param limit - maximum accepted bytes.
 * @returns exact body bytes.
 */
function readLimitedBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
    }
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const onData = (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.resume()
        settle(reject, new BodyTooLargeError(limit))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => settle(resolve, Buffer.concat(chunks))
    const onError = (error) => settle(reject, error)
    const onAborted = () => settle(reject, new Error('request aborted'))
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
    if (req.readableEnded === true) onEnd()
  })
}

/**
 * Match the configured base path and return the optional Session suffix.
 * @param pathname - request pathname.
 * @param base - configured base path.
 * @returns '' for the base path, the decoded Session id for one segment, or undefined.
 */
export function matchRoute(pathname, base) {
  if (pathname === base) return ''
  if (!pathname.startsWith(`${base}/`)) return undefined
  const rest = pathname.slice(base.length + 1)
  if (rest === '' || rest.includes('/')) return undefined
  let decoded
  try {
    decoded = decodeURIComponent(rest)
  } catch {
    return undefined
  }
  return SESSION_SUFFIX.test(decoded) ? decoded : undefined
}

/**
 * Read the caller-supplied delivery id, bounded for logs and responses.
 * @param headers - request headers.
 * @returns the value, undefined when absent, or null when malformed.
 */
function suppliedDeliveryId(headers) {
  const supplied = headerValue(headers, DELIVERY_HEADER)
  if (typeof supplied !== 'string' || supplied === '') return undefined
  if (!/^[A-Za-z0-9._:-]{1,200}$/u.test(supplied)) return null
  return supplied
}

/**
 * Build the deduplication key.
 *
 * A signed delivery keys on the exact signed material (`<unix>.<body>`) rather
 * than the unsigned delivery header, so replaying a captured request with a
 * fresh `X-Donetick-Delivery` still collapses. Unsigned mode has no stronger
 * identity than the caller-supplied header.
 * @param signedTimestamp - verified unix timestamp, or undefined when unsigned.
 * @param deliveryId - caller-supplied id.
 * @param rawBody - exact body bytes.
 * @returns a namespaced ledger key.
 */
export function dedupeKeyOf(signedTimestamp, deliveryId, rawBody) {
  if (signedTimestamp !== undefined) {
    const digest = createHash('sha256').update(`${signedTimestamp}.`).update(rawBody).digest('hex')
    return `sig:${digest}`
  }
  return `delivery:${deliveryId}`
}

/**
 * Map one injector failure onto the HTTP response.
 * @param res - Node response.
 * @param error - failure thrown by the injector or mirrored from a concurrent claim.
 * @param deliveryId - delivery identity for the log line.
 * @param logger - optional Host logger.
 */
function respondInjectionFailure(res, error, deliveryId, logger) {
  const status = Number.isInteger(error?.status) ? error.status : 500
  const code = typeof error?.code === 'string' ? error.code : 'injection-failed'
  const message = status >= 500 ? 'could not inject the webhook into the target Session' : String(error?.message ?? 'injection failed')
  logger?.warn?.(`dsh-donetick-webhook: delivery ${deliveryId} failed (${code}): ${String(error?.cause ?? error)}`)
  failure(res, status, code, message)
}

/**
 * Build the Node request handler.
 * @param options - resolved config, ledger, injector, logger, and clock.
 * @returns `(req, res) => Promise<void>` suitable for `webServer.register`.
 */
export function createWebhookHandler({ config, ledger, inject, logger, now = Date.now }) {
  return async function handler(req, res) {
    try {
      await handleRequest(req, res, { config, ledger, inject, logger, now })
    } catch (error) {
      logger?.warn?.(`dsh-donetick-webhook: unhandled request error: ${String(error)}`)
      if (!res.headersSent) failure(res, 500, 'internal-error', 'internal error')
      else res.end()
    }
  }
}

async function handleRequest(req, res, { config, ledger, inject, logger, now }) {
  const target = new URL(req.url ?? '/', 'http://dsh.local')
  const suffix = matchRoute(target.pathname, config.path)
  if (suffix === undefined) {
    failure(res, 404, 'not-found', 'unknown webhook path')
    return
  }

  const method = req.method ?? 'GET'
  if (method === 'GET' || method === 'HEAD') {
    if (suffix !== '') {
      failure(res, 404, 'not-found', 'unknown webhook path', { head: method === 'HEAD' })
      return
    }
    sendJson(res, 200, {
      ok: true,
      name: 'dsh-donetick-webhook',
      path: config.path,
      signature: config.secret !== '',
      hasDefaultSession: config.sessionId !== '',
      toleranceSeconds: config.toleranceSeconds,
      maxBodyBytes: config.maxBodyBytes,
      debug: config.debug,
    }, { head: method === 'HEAD' })
    return
  }
  if (method !== 'POST') {
    res.setHeader('allow', 'GET, HEAD, POST')
    failure(res, 405, 'method-not-allowed', 'use POST for a webhook delivery')
    return
  }

  logReceived(req, target.pathname, suffix, config, logger)

  const contentType = headerValue(req.headers, 'content-type')
  if (contentType !== undefined && !/^application\/json(?:\s*;|$)/iu.test(contentType)) {
    failure(res, 415, 'unsupported-media-type', 'content-type must be application/json')
    return
  }
  const declaredLength = headerValue(req.headers, 'content-length')
  if (declaredLength !== undefined && /^\d+$/u.test(declaredLength) && Number(declaredLength) > config.maxBodyBytes) {
    failure(res, 413, 'body-too-large', `request body exceeds ${config.maxBodyBytes} bytes`)
    return
  }

  let rawBody
  try {
    rawBody = await readLimitedBody(req, config.maxBodyBytes)
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      failure(res, 413, 'body-too-large', error.message)
      return
    }
    failure(res, 400, 'body-read-failed', 'could not read the request body')
    return
  }

  let signedTimestamp
  if (config.secret !== '') {
    const verdict = verifyDonetickSignature({
      secret: config.secret,
      rawBody,
      signatureHeader: headerValue(req.headers, SIGNATURE_HEADER),
      timestampHeader: headerValue(req.headers, TIMESTAMP_HEADER),
      nowMs: now(),
      toleranceSeconds: config.toleranceSeconds,
    })
    if (!verdict.ok) {
      logger?.warn?.(`dsh-donetick-webhook: rejected delivery (${verdict.code})`)
      failure(res, 401, verdict.code, verdict.message)
      return
    }
    signedTimestamp = verdict.timestamp
  }

  let body
  try {
    body = JSON.parse(rawBody.toString('utf8'))
  } catch {
    failure(res, 400, 'invalid-json', 'request body is not valid JSON')
    return
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    failure(res, 400, 'invalid-body', 'request body must be a JSON object')
    return
  }
  const event = typeof body.type === 'string' ? body.type.trim() : ''
  if (event === '' || event.length > 200) {
    failure(res, 400, 'invalid-event', 'body.type must name the webhook event')
    return
  }

  const sessionId = suffix !== '' ? suffix : config.sessionId
  if (sessionId === '') {
    failure(res, 503, 'no-target-session', 'no target Session is configured; append one to the webhook path or set sessionId')
    return
  }

  const suppliedId = suppliedDeliveryId(req.headers)
  if (suppliedId === null) {
    failure(res, 400, 'invalid-delivery-id', 'X-Donetick-Delivery must be 1-200 letters, digits, ".", "_", ":", or "-"')
    return
  }
  if (suppliedId === undefined && signedTimestamp === undefined) {
    failure(res, 400, 'missing-delivery-id', 'X-Donetick-Delivery is required for an unsigned delivery')
    return
  }
  const deliveryId = suppliedId
    ?? `sha256:${createHash('sha256').update(`${signedTimestamp}.`).update(rawBody).digest('hex').slice(0, 32)}`
  const dedupeKey = dedupeKeyOf(signedTimestamp, deliveryId, rawBody)

  const receivedAt = new Date(now()).toISOString()
  const prompt = renderWebhookPrompt({
    event,
    deliveryId,
    rawBody,
    receivedAt,
    maxPromptChars: config.maxPromptChars,
  })

  const reservation = ledger.begin(dedupeKey)
  if (reservation.state === 'duplicate') {
    sendJson(res, 202, { ok: true, duplicate: true, event, deliveryId, sessionId })
    return
  }
  if (reservation.state === 'in-progress') {
    // Donetick records every >=400 as a failure; mirror the running claim's
    // outcome instead of failing a concurrent copy of the same delivery.
    const outcome = await reservation.settled
    if (outcome.ok === true) {
      sendJson(res, 202, {
        ok: true,
        duplicate: true,
        event,
        deliveryId,
        sessionId,
        messageId: outcome.value?.messageId,
      })
    } else {
      respondInjectionFailure(res, outcome.error, deliveryId, logger)
    }
    return
  }

  let receipt
  try {
    receipt = await inject(sessionId, prompt)
  } catch (error) {
    ledger.release(dedupeKey, error)
    respondInjectionFailure(res, error, deliveryId, logger)
    return
  }
  ledger.commit(dedupeKey, receipt)
  logger?.info?.(`dsh-donetick-webhook: delivered ${deliveryId} to ${sessionId}`)
  sendJson(res, 202, {
    ok: true,
    event,
    deliveryId,
    sessionId,
    messageId: receipt?.messageId,
    receivedAt,
  })
}
