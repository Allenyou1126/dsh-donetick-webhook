/**
 * In-memory delivery ledger.
 *
 * Donetick sends `X-Donetick-Delivery` for every attempt and does not retry on
 * its own, so this is a short replay/duplicate guard, not a durable queue. A
 * restarted Host forgets the window; that is acceptable because the session log
 * still receives each successfully flushed prompt exactly once per accepted
 * request.
 *
 * Concurrent copies of the same key share one injection: the first claim runs,
 * later callers receive a promise that settles with the first outcome, so a
 * duplicate never reports a failure while the original is still succeeding.
 */

/** @typedef {{ ok: true, value: unknown } | { ok: false, error: unknown }} LedgerOutcome */
/** @typedef {{ state: 'new' } | { state: 'duplicate' } | { state: 'in-progress', settled: Promise<LedgerOutcome> }} LedgerReservation */

export class DeliveryLedger {
  #ttlMs
  #maxEntries
  #now
  #seen = new Map()
  #pending = new Map()

  /**
   * @param options - window length, bound, and clock.
   */
  constructor({ ttlMs = 600_000, maxEntries = 2048, now = Date.now } = {}) {
    this.#ttlMs = Math.max(0, ttlMs)
    this.#maxEntries = Math.max(1, maxEntries)
    this.#now = now
  }

  /** Whether deduplication is enabled. */
  get enabled() {
    return this.#ttlMs > 0
  }

  #prune() {
    if (this.#seen.size <= this.#maxEntries) return
    const cutoff = this.#now()
    for (const [id, expiresAt] of this.#seen) {
      if (expiresAt <= cutoff || this.#seen.size > this.#maxEntries) this.#seen.delete(id)
    }
  }

  /**
   * Claim one delivery for injection.
   * @param key - signature-material or delivery key; an empty string disables the guard.
   * @returns new when the caller owns the injection, duplicate when it already
   * succeeded, or in-progress plus the outcome promise of the running claim.
   * @type {(key: string) => LedgerReservation}
   */
  begin(key) {
    if (!this.enabled || key === '') return { state: 'new' }
    this.#prune()
    const expiresAt = this.#seen.get(key)
    if (expiresAt !== undefined && expiresAt > this.#now()) return { state: 'duplicate' }
    const running = this.#pending.get(key)
    if (running !== undefined) return { state: 'in-progress', settled: running.promise }
    let resolve
    const promise = new Promise((settle) => { resolve = settle })
    this.#pending.set(key, { promise, resolve })
    return { state: 'new' }
  }

  /**
   * Record one successful injection and wake any waiters.
   * @param key - reservation key.
   * @param value - acknowledgement returned by the injector.
   */
  commit(key, value) {
    if (!this.enabled || key === '') return
    const running = this.#pending.get(key)
    this.#pending.delete(key)
    this.#seen.set(key, this.#now() + this.#ttlMs)
    this.#prune()
    running?.resolve({ ok: true, value })
  }

  /**
   * Release a failed claim and let waiters mirror the failure.
   * @param key - reservation key.
   * @param error - failure the original caller will report.
   */
  release(key, error) {
    if (!this.enabled || key === '') return
    const running = this.#pending.get(key)
    this.#pending.delete(key)
    running?.resolve({ ok: false, error })
  }
}
