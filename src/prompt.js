/**
 * Model-facing framing for one injected webhook.
 *
 * The shape deliberately mirrors Schedule's reminder framing: a stable first
 * line, one origin sentence, then JSON-escaped dynamic fields. That keeps the
 * message readable in the transcript and makes the external origin obvious to
 * the model without pretending the payload is a human instruction.
 */

/** First line of every injected message. */
export const WEBHOOK_FRAMING_TAG = '[DONETICK WEBHOOK]'
/** Origin sentence shared by every injected message. */
export const WEBHOOK_ORIGIN = 'This is a webhook message from Donetick'

/**
 * Bound the raw payload embedded in the prompt.
 * Truncation is explicit, so the model never mistakes a cut JSON document for
 * a complete one.
 * @param rawBody - exact received body text.
 * @param maxChars - character ceiling.
 * @returns the text to embed plus truncation metadata.
 */
export function boundPayload(rawBody, maxChars) {
  if (rawBody.length <= maxChars) return { text: rawBody, truncated: false, chars: rawBody.length }
  return { text: rawBody.slice(0, maxChars), truncated: true, chars: rawBody.length }
}

/**
 * Render the prompt for one webhook delivery.
 * @param input - event type, delivery identity, payload bytes, and receipt time.
 * @returns stable model-visible text.
 */
export function renderWebhookPrompt({ event, deliveryId, rawBody, receivedAt, maxPromptChars }) {
  const bodyText = rawBody.toString('utf8')
  const bounded = boundPayload(bodyText, maxPromptChars)
  const lines = [
    WEBHOOK_FRAMING_TAG,
    WEBHOOK_ORIGIN,
    `event: ${JSON.stringify(event)}`,
    `delivery_id_json: ${JSON.stringify(deliveryId)}`,
    `received_at: ${JSON.stringify(receivedAt)}`,
  ]
  if (bounded.truncated) {
    lines.push(`payload_json_prefix: ${bounded.text}`)
    lines.push('payload_truncated: true')
    lines.push(`payload_chars: ${bounded.chars}`)
  } else {
    lines.push(`payload_json: ${bounded.text}`)
  }
  return lines.join('\n')
}
