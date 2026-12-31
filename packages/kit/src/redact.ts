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

const TOKEN_PATTERNS =
	/\b(?:sk-[A-Za-z0-9_-]{16,}|xox[abposr]-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b)/g

/** `Bearer <token>` keeps the scheme so the text still reads. */
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi

/** Shorter configured values would mask ordinary words. */
const MIN_SECRET_LENGTH = 6

/** True when `JSON.stringify(value).slice(1, -1)` differs from `value` (quotes, backslashes, control chars, or lone surrogates). */
function needsJsonEscape(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i)
		if (code < 0x20 || code === 0x22 || code === 0x5c) return true
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(i + 1)
			if (next >= 0xdc00 && next <= 0xdfff) {
				i++
				continue
			}
			return true
		}
		if (code >= 0xdc00 && code <= 0xdfff) return true
	}
	return false
}

export function redact(text: string, secrets: readonly (string | undefined)[] = []) {
	if (!text) return text
	let out = text
	if (secrets.length > 0) {
		const values: string[] = []
		const seen = secrets.length > 1 ? new Set<string>() : null
		for (const secret of secrets) {
			const trimmed = secret?.trim()
			if (trimmed && trimmed.length >= MIN_SECRET_LENGTH) {
				if (seen) {
					if (seen.has(trimmed)) continue
					seen.add(trimmed)
				}
				values.push(trimmed)
			}
		}
		// Longest first: masking a value that is part of a longer one would leave the rest of the longer one readable.
		if (values.length > 1) values.sort((a, b) => b.length - a.length)
		for (const value of values) {
			// The value as written, and as it appears inside a JSON string.
			if (out.includes(value)) out = out.replaceAll(value, REDACTED)
			if (needsJsonEscape(value)) {
				const jsonForm = JSON.stringify(value).slice(1, -1)
				if (jsonForm !== value && out.includes(jsonForm)) out = out.replaceAll(jsonForm, REDACTED)
			}
		}
	}
	if (out.includes('-----BEGIN ')) out = redactPemBlocks(out)
	out = out.replace(TOKEN_PATTERNS, REDACTED)
	return out.replace(BEARER, `$1${REDACTED}`)
}
