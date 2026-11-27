/**
 * dsh-donetick-webhook: receive a Donetick webhook and inject it into a chosen
 * DeepSeek Harness Session as a reminder-style prompt.
 *
 * The Host row owns one anonymous prefix route. Authentication is the optional
 * Donetick HMAC signature; the target Session is either a path suffix on the
 * webhook URL or the configured default.
 */
import { Config, resolveConfig } from './config.js'
import { injectIntoSession } from './delivery.js'
import { DeliveryLedger } from './ledger.js'
import { createWebhookHandler } from './routes.js'

export const name = 'dsh-donetick-webhook'
export const inject = ['webServer', 'sessions']
export { Config }

/**
 * Mount the route.
 * @param ctx - Host context with `webServer` and `sessions`.
 * @param rawConfig - Schemastery-validated row config.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const ledger = new DeliveryLedger({ ttlMs: config.dedupeSeconds * 1000 })
  const handler = createWebhookHandler({
    config,
    ledger,
    logger: ctx.logger,
    inject: (sessionId, text) => injectIntoSession({ ctx, sessionId, text, logger: ctx.logger }),
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: config.path,
    handler,
    // Donetick cannot carry a browser cookie; the signature is the gate.
    auth: 'anonymous',
  }))

  if (config.secret === '') {
    ctx.logger?.warn?.(
      `dsh-donetick-webhook: ${config.path} is unauthenticated because no signing secret is configured; `
      + `set DSH_DONETICK_WEBHOOK_SECRET or Config.signingSecret before exposing this Host`,
    )
  } else {
    ctx.logger?.info?.(`dsh-donetick-webhook: signature verification enabled (${config.secretSource})`)
  }
  if (config.sessionId === '') {
    ctx.logger?.info?.(
      `dsh-donetick-webhook: listening at ${config.path}; no default Session, so use ${config.path}/<sessionId>`,
    )
  } else {
    ctx.logger?.info?.(`dsh-donetick-webhook: listening at ${config.path}, default Session ${config.sessionId}`)
  }
}
