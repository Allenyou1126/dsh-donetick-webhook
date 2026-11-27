/**
 * Session delivery: resolve the target Agent, enqueue one user message whose
 * source names this plugin, and wait for the Session log to acknowledge it.
 *
 * This follows Schedule's delivery path (`createUserMessage` -> `followup` ->
 * `sessions.flush`) so a webhook arrives as a durable, replayable turn input
 * instead of transient process state.
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'

/** A delivery failure that already knows the HTTP status and stable code. */
export class DeliveryError extends Error {
  /**
   * @param status - HTTP status to answer with.
   * @param code - stable machine-readable code.
   * @param message - operator-facing diagnostic, safe to return.
   * @param options - optional underlying cause.
   */
  constructor(status, code, message, options) {
    super(message, options)
    this.name = 'DeliveryError'
    this.status = status
    this.code = code
  }
}

/**
 * Resolve one Session to a live Agent, resuming it when it is cold.
 * @param ctx - Host context.
 * @param sessionId - target Session id.
 * @returns the live Agent.
 */
async function resolveAgent(ctx, sessionId) {
  const registry = ctx.get('workspaceRegistry')
  if (registry?.archivedSessionIds?.includes(sessionId) === true) {
    throw new DeliveryError(409, 'session-archived', `Session ${sessionId} is archived`)
  }
  const controller = ctx.get('sessionController')
  if (controller == null || typeof controller.resolveAgent !== 'function') {
    throw new DeliveryError(503, 'session-controller-unavailable', 'this deployment cannot resume a Session from the Host')
  }
  let result
  try {
    result = await controller.resolveAgent(sessionId)
  } catch (error) {
    throw new DeliveryError(500, 'session-resolve-failed', `could not resolve Session ${sessionId}`, { cause: error })
  }
  if (result !== null && typeof result === 'object' && 'error' in result) {
    const failure = result.error
    const code = typeof failure?.code === 'string' ? failure.code : 'session-resolve-failed'
    const status = code === 'session/not-found' ? 404 : code === 'session/agent-busy' || code === 'session/writer-held' ? 409 : 503
    throw new DeliveryError(status, code, `could not resolve Session ${sessionId}: ${failure?.message ?? code}`)
  }
  if (result === null || typeof result !== 'object' || result.agent === undefined) {
    throw new DeliveryError(500, 'session-resolve-failed', `could not resolve Session ${sessionId}`)
  }
  return result.agent
}

/**
 * Inject one already-verified webhook prompt into a Session.
 * @param input - Host context, target Session, exact model-facing text, and logger.
 * @returns the acknowledged message identity.
 */
export async function injectIntoSession({ ctx, sessionId, text, logger }) {
  const agent = await resolveAgent(ctx, sessionId)
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    // The Web chat renders this supported source family as a Webhook turn
    // trigger instead of an unknown "Execution requested" row.
    source: { kind: 'webhook', provider: 'donetick' },
  })
  try {
    agent.followup(message)
  } catch (error) {
    throw new DeliveryError(500, 'session-followup-failed', `could not enqueue the prompt for Session ${sessionId}`, { cause: error })
  }
  let flushed
  try {
    flushed = await ctx.sessions.flush(agent.session)
  } catch (error) {
    throw new DeliveryError(500, 'session-flush-failed', `Session ${sessionId} did not acknowledge persistence`, { cause: error })
  }
  if (flushed !== true) {
    throw new DeliveryError(500, 'session-flush-failed', `Session ${sessionId} did not acknowledge persistence`)
  }
  logger?.info?.(`dsh-donetick-webhook: injected into ${sessionId} (${message.id})`)
  return { messageId: message.id }
}
