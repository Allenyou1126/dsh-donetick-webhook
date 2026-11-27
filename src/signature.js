/**
 * Donetick webhook authentication.
 *
 * Donetick signs `<unix>.<raw body>` with HMAC-SHA256 when
 * `webhook.signing_secret` is configured and sends:
 *
 *   X-Donetick-Signature: t=<unix>,v1=<lowercase hex>
 *   X-Donetick-Timestamp: <unix>
 *
 * The timestamp is part of the signed material, so verification must use the
 * raw bytes exactly as received, check the clock window, and compare the MAC
 * in constant time. A captured delivery must not be replayable later.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

/** Header carrying the Stripe-style signature value. */
export const SIGNATURE_HEADER = 'x-donetick-signature'
/** Header carrying the same unix timestamp as a second copy. */
export const TIMESTAMP_HEADER = 'x-donetick-timestamp'
/** Header naming the event type. Not signed, so only used for routing/display. */
export const EVENT_HEADER = 'x-donetick-event'
/** Header naming one delivery attempt; used for idempotency, not authentication. */
export const DELIVERY_HEADER = 'x-donetick-delivery'

const DIGITS = /^\d{1,12}$/u
const HEX_64 = /^[0-9a-fA-F]{64}$/u

/**
 * Read one request header as a single string.
 * @param headers - Node's lower-cased header bag.
 * @param name - lower-case header name.
 * @returns the first value, or undefined.
 */
export function headerValue(headers, name) {
  const value = headers?.[name]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined
  return undefined
}

/**
 * Parse the `t=<unix>,v1=<hex>` header without trusting either value.
 * @param header - raw signature header.
 * @returns parsed timestamp text and MAC text, or undefined.
 */
export function parseSignature(header) {
  if (typeof header !== 'string' || header === '') return undefined
  let timestamp
  let v1
  for (const part of header.split(',')) {
    const at = part.indexOf('=')
    if (at <= 0) continue
    const key = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (key === 't' && timestamp === undefined) timestamp = value
    else if (key === 'v1' && v1 === undefined) v1 = value
  }
  if (timestamp === undefined || v1 === undefined) return undefined
  return { timestamp, v1 }
}

/**
 * Compute the header value Donetick would send for one body.
 * Exported for tests and for operators building a self-check.
 * @param secret - shared signing secret, used verbatim.
 * @param timestamp - unix seconds, as a string or number.
 * @param rawBody - exact body bytes.
 * @returns the `t=...,v1=...` value.
 */
export function signDonetick(secret, timestamp, rawBody) {
  const unix = String(timestamp)
  const mac = createHmac('sha256', secret).update(`${unix}.`).update(rawBody).digest('hex')
  return `t=${unix},v1=${mac}`
}

/**
 * Verify one delivery's signature.
 * @param input - secret, raw bytes, headers, clock, and tolerance.
 * @returns a success carrying the signed unix timestamp, or a stable failure code.
 */
export function verifyDonetickSignature({
  secret,
  rawBody,
  signatureHeader,
  timestampHeader,
  nowMs = Date.now(),
  toleranceSeconds = 300,
}) {
  if (typeof signatureHeader !== 'string' || signatureHeader === '') {
    return { ok: false, code: 'missing-signature', message: 'missing X-Donetick-Signature header' }
  }
  if (!Buffer.isBuffer(rawBody)) {
    return { ok: false, code: 'invalid-body', message: 'request body was not read as bytes' }
  }
  const parsed = parseSignature(signatureHeader)
  if (parsed === undefined) {
    return { ok: false, code: 'malformed-signature', message: 'signature header must contain t and v1' }
  }
  if (!DIGITS.test(parsed.timestamp)) {
    return { ok: false, code: 'invalid-timestamp', message: 'signature timestamp is not a unix time' }
  }
  if (typeof timestampHeader === 'string' && timestampHeader !== '' && timestampHeader !== parsed.timestamp) {
    return { ok: false, code: 'timestamp-mismatch', message: 'X-Donetick-Timestamp does not match the signature timestamp' }
  }

  const timestamp = Number(parsed.timestamp)
  const skewSeconds = Math.abs(nowMs / 1000 - timestamp)
  if (skewSeconds > toleranceSeconds) {
    return { ok: false, code: 'timestamp-out-of-window', message: 'signature timestamp is outside the allowed clock window' }
  }

  if (!HEX_64.test(parsed.v1)) {
    return { ok: false, code: 'invalid-encoding', message: 'signature v1 is not a 64-character hex digest' }
  }
  const given = Buffer.from(parsed.v1, 'hex')
  const expected = createHmac('sha256', secret).update(`${parsed.timestamp}.`).update(rawBody).digest()
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, code: 'signature-mismatch', message: 'signature does not match the request body' }
  }
  return { ok: true, timestamp }
}
