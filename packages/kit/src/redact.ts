/**
 * Masks secrets in text before it is stored or sent anywhere a person or a
 * log can read it. Catches common credential shapes and any secret values the
 * caller names. It is a safety net, not a guarantee: an unknown token format
 * passes through.
 */

export const REDACTED = '[REDACTED]'

const PATTERNS: readonly RegExp[] = [
	// PEM blocks: private keys, certificates. The body may hold real or JSON-escaped newlines.
	/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g,
	// OpenAI- and Anthropic-style API keys (sk-..., sk-ant-..., sk-proj-...).
	/\bsk-[A-Za-z0-9_-]{16,}/g,
	// Slack tokens.
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	// GitHub tokens: classic, OAuth, app, refresh, and fine-grained.
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	// AWS access key ids.
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
]

/** `Bearer <token>` keeps the scheme so the text still reads. */
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi

/** Shorter configured values would mask ordinary words. */
const MIN_SECRET_LENGTH = 6

export function redact(text: string, secrets: readonly (string | undefined)[] = []) {
	let out = text
	for (const secret of secrets) {
		const value = secret?.trim()
		if (!value || value.length < MIN_SECRET_LENGTH) continue
		// The value as written, and as it appears inside a JSON string.
		for (const form of new Set([value, JSON.stringify(value).slice(1, -1)])) {
			out = out.split(form).join(REDACTED)
		}
	}
	for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED)
	return out.replace(BEARER, `$1${REDACTED}`)
}
