/**
 * Masks secrets in text before it is stored or sent anywhere a person or a
 * log can read it. Catches common credential shapes and any secret values the
 * caller names. It is a safety net, not a guarantee: an unknown token format
 * passes through.
 */

export const REDACTED = '[REDACTED]'

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]+-----/g
const PEM_END = /-----END [A-Z0-9 ]+-----/g

/**
 * Masks PEM blocks (private keys, certificates) in linear time without
 * backtracking across unclosed headers.
 */
function redactPemBlocks(text: string): string {
	PEM_BEGIN.lastIndex = 0
	const firstBegin = PEM_BEGIN.exec(text)
	if (!firstBegin) return text

	let out = ''
	let cursor = 0
	let begin: RegExpExecArray | null = firstBegin
	while (begin) {
		PEM_END.lastIndex = begin.index + begin[0].length
		const end = PEM_END.exec(text)
		if (!end) break
		out += text.slice(cursor, begin.index) + REDACTED
		cursor = end.index + end[0].length
		PEM_BEGIN.lastIndex = cursor
		begin = PEM_BEGIN.exec(text)
	}
	return out + text.slice(cursor)
}

const PATTERNS: readonly RegExp[] = [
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
	// Longest first: masking a value that is part of a longer one would leave the rest of the longer one readable.
	const values = secrets
		.map((secret) => secret?.trim() ?? '')
		.filter((value) => value.length >= MIN_SECRET_LENGTH)
		.sort((a, b) => b.length - a.length)
	for (const value of values) {
		// The value as written, and as it appears inside a JSON string.
		for (const form of new Set([value, JSON.stringify(value).slice(1, -1)])) {
			out = out.split(form).join(REDACTED)
		}
	}
	out = redactPemBlocks(out)
	for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED)
	return out.replace(BEARER, `$1${REDACTED}`)
}
