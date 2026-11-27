/**
 * Plugin configuration: the Schemastery row contract plus one resolved,
 * validated runtime shape. Secret values never enter this object unless the
 * operator explicitly puts one in `signingSecret`.
 */
import Schema from '@deepseek-ai/schemastery'

/** Default route of the webhook receiver. */
export const DEFAULT_PATH = '/webhook/donetick'
/** Environment variable read for the optional HMAC signing secret. */
export const DEFAULT_SECRET_ENV = 'DSH_DONETICK_WEBHOOK_SECRET'
/** Environment variable read when no default target Session is configured. */
export const SESSION_ENV = 'DSH_DONETICK_WEBHOOK_SESSION'
/** Environment variable read when the configured path is empty. */
export const PATH_ENV = 'DSH_DONETICK_WEBHOOK_PATH'
/** Environment variable that forces the one-line receipt log on. */
export const DEBUG_ENV = 'DSH_DONETICK_WEBHOOK_DEBUG'

/** Longest accepted route path. */
const MAX_PATH_LENGTH = 160
/** Longest accepted Session id segment. */
const MAX_SESSION_ID_LENGTH = 160
/** Environment variable names are POSIX shell identifiers. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u
/** Session ids appear in a URL path segment. */
const SESSION_ID = /^[A-Za-z0-9._:-]+$/u

/**
 * Cordis validates this schema before `apply` runs.
 * Every number is validated again by {@link resolveConfig}; the schema defaults
 * only keep the row editable without requiring the operator to repeat them.
 */
export const Config = Schema.object({
  /** Absolute route path, without a trailing slash. */
  path: Schema.string().default('').max(MAX_PATH_LENGTH)
    .description('Absolute ASCII route path, for example /webhook/donetick; no trailing slash.'),
  /** Default target Session id; a path suffix on the webhook URL overrides it. */
  sessionId: Schema.string().default('').max(MAX_SESSION_ID_LENGTH)
    .description('Default target Session id; the webhook URL path suffix overrides it.'),
  /** Optional shared secret used verbatim as the HMAC-SHA256 key. */
  signingSecret: Schema.string().default('').max(8192)
    .description('Optional shared signing secret. Prefer signingSecretEnv so the secret stays out of configuration.'),
  /** Environment variable that supplies the secret when `signingSecret` is empty. */
  signingSecretEnv: Schema.string().default(DEFAULT_SECRET_ENV).pattern(/^$|^[A-Za-z_][A-Za-z0-9_]*$/u)
    .description('Environment variable holding the signing secret when signingSecret is empty.'),
  /** Accepted clock skew, in seconds, on the signed timestamp. */
  toleranceSeconds: Schema.number().default(300).min(0).max(86_400)
    .description('Accepted clock skew in seconds for X-Donetick-Timestamp.'),
  /** Raw request body ceiling, in bytes. */
  maxBodyBytes: Schema.number().default(1024 * 1024).min(1024).max(16 * 1024 * 1024)
    .description('Maximum webhook body size in bytes.'),
  /** Character ceiling for the payload embedded in the prompt. */
  maxPromptChars: Schema.number().default(60_000).min(1000).max(1024 * 1024)
    .description('Maximum payload characters embedded in the injected prompt; larger payloads are marked truncated.'),
  /** Delivery-id deduplication window, in seconds; 0 disables deduplication. */
  dedupeSeconds: Schema.number().default(600).min(0).max(86_400)
    .description('In-memory delivery deduplication window in seconds; 0 disables it.'),
  /** Emit exactly one metadata-only log line when a WebHook POST arrives. */
  debug: Schema.boolean().default(false)
    .description('Log one metadata-only line per received WebHook POST; never logs the body or signing secret.'),
})

/** A validated configuration or the reason activation must stay inactive. */
export class ConfigError extends Error {
  /** @param message - actionable operator-facing diagnostic. */
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function booleanFlag(value) {
  if (typeof value !== 'string') return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
}

function integerInRange(raw, name, fallback, min, max) {
  const value = raw ?? fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

/**
 * Validate one route path.
 * @param value - configured path.
 * @returns the same path when it is a usable exact prefix.
 */
export function normalizePath(value) {
  const path = text(value)
  if (path === '') return DEFAULT_PATH
  if (path.length > MAX_PATH_LENGTH) throw new ConfigError(`path must be at most ${MAX_PATH_LENGTH} characters`)
  if (!path.startsWith('/')) throw new ConfigError('path must start with "/"')
  if (path === '/') throw new ConfigError('path must not be the site root')
  if (path.endsWith('/')) throw new ConfigError('path must not end with "/"')
  if (path.includes('?') || path.includes('#')) {
    throw new ConfigError('path must not contain a query or fragment')
  }
  // URL.pathname percent-encodes non-ASCII; keep the configured route in the
  // same ASCII form so it can actually match. "%" is excluded to avoid an
  // accidental double-encoding mismatch.
  if (!/^[\x21-\x24\x26-\x7E]+$/u.test(path)) {
    throw new ConfigError('path must be printable ASCII without "%" or whitespace')
  }
  if (path.startsWith('/api/') || path === '/api') throw new ConfigError('path must not sit under /api')
  return path
}

/**
 * Validate one Session id supplied by config or a path suffix.
 * @param value - candidate id.
 * @returns the trimmed id.
 */
export function normalizeSessionId(value) {
  const id = text(value)
  if (id === '') return ''
  if (id.length > MAX_SESSION_ID_LENGTH) throw new ConfigError(`sessionId must be at most ${MAX_SESSION_ID_LENGTH} characters`)
  if (!SESSION_ID.test(id)) throw new ConfigError('sessionId may contain only letters, digits, ".", "_", ":", and "-"')
  return id
}

/**
 * Validate one environment variable name.
 * @param value - candidate name.
 * @returns the name, or the default when empty.
 */
export function normalizeEnvName(value) {
  const name = text(value)
  if (name === '') return DEFAULT_SECRET_ENV
  if (!ENV_NAME.test(name)) throw new ConfigError('signingSecretEnv must be a POSIX environment variable name')
  return name
}

/**
 * Resolve and validate the row config against the launch environment.
 * Configuration values win over environment variables; an empty config value
 * falls through to its environment counterpart.
 * @param raw - Schemastery-validated row config.
 * @param env - environment source, injectable for tests.
 * @returns resolved runtime configuration.
 */
export function resolveConfig(raw = {}, env = process.env) {
  const path = normalizePath(text(raw.path) === '' ? env[PATH_ENV] : raw.path)
  const sessionId = normalizeSessionId(text(raw.sessionId) === '' ? env[SESSION_ENV] : raw.sessionId)
  const secretEnv = normalizeEnvName(raw.signingSecretEnv)
  const inlineSecret = typeof raw.signingSecret === 'string' ? raw.signingSecret : ''
  const envSecret = typeof env[secretEnv] === 'string' ? env[secretEnv] : ''
  const secret = inlineSecret === '' ? envSecret : inlineSecret
  const secretSource = inlineSecret === '' ? (envSecret === '' ? 'none' : 'env') : 'config'

  return {
    path,
    sessionId,
    secret,
    secretSource,
    secretEnv,
    toleranceSeconds: integerInRange(raw.toleranceSeconds, 'toleranceSeconds', 300, 0, 86_400),
    maxBodyBytes: integerInRange(raw.maxBodyBytes, 'maxBodyBytes', 1024 * 1024, 1024, 16 * 1024 * 1024),
    maxPromptChars: integerInRange(raw.maxPromptChars, 'maxPromptChars', 60_000, 1000, 1024 * 1024),
    dedupeSeconds: integerInRange(raw.dedupeSeconds, 'dedupeSeconds', 600, 0, 86_400),
    // Configuration can turn debugging on; the environment variable can also
    // force it on, which is useful when the profile row is not being edited.
    debug: raw.debug === true || booleanFlag(env[DEBUG_ENV]),
  }
}
