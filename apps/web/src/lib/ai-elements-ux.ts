// Pure formatting, language classification, and safe-URL helpers for AI Elements tool & citation views.
import { detectArtifactKind } from '@/lib/artifact-preview'

export type ClassifiedToolOutput =
	| { readonly mode: 'code'; readonly language: 'json' | 'diff'; readonly text: string }
	| { readonly mode: 'plain'; readonly text: string }

/** Safely formats a tool payload as pretty JSON without throwing on circular or BigInt values. */
export function safeFormatToolJson(value: unknown): string {
	if (value === undefined) return ''
	try {
		return JSON.stringify(value, null, 2) ?? ''
	} catch {
		return '[unserializable value]'
	}
}

/**
 * Classifies a tool output for rendering so valid JSON and unified diffs get syntax highlighting
 * while plain text renders cleanly without broken Shiki JSON error tokens.
 */
export function classifyToolOutput(output: unknown): ClassifiedToolOutput | null {
	if (output === null || output === undefined) return null
	if (typeof output === 'string') {
		const trimmed = output.trim()
		if (
			(trimmed.startsWith('{') && trimmed.endsWith('}')) ||
			(trimmed.startsWith('[') && trimmed.endsWith(']'))
		) {
			try {
				JSON.parse(trimmed)
				return { mode: 'code', language: 'json', text: output }
			} catch {
				// Not valid JSON; fall through to diff/plain classification.
			}
		}
		if (detectArtifactKind({ content: output }) === 'diff') {
			return { mode: 'code', language: 'diff', text: output }
		}
		return { mode: 'plain', text: output }
	}
	if (typeof output === 'object') {
		return { mode: 'code', language: 'json', text: safeFormatToolJson(output) }
	}
	if (typeof output === 'number' || typeof output === 'boolean' || typeof output === 'bigint') {
		return { mode: 'plain', text: String(output) }
	}
	return null
}

/** Returns a sanitized `http:`/`https:` URL suitable for `<a href>`, or `null` for unsafe schemes. */
export function safeCitationHref(url: string | undefined): string | null {
	if (!url) return null
	const trimmed = url.trim()
	if (!trimmed) return null
	try {
		const parsed = new URL(trimmed)
		return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
	} catch {
		return null
	}
}

/** Extracts a clean display hostname (without leading `www.`) for a citation URL. */
export function citationHostLabel(url: string | undefined): string {
	if (!url) return 'unknown'
	const trimmed = url.trim()
	if (!trimmed) return 'unknown'
	try {
		return new URL(trimmed).hostname.replace(/^www\./, '') || trimmed
	} catch {
		return trimmed
	}
}
