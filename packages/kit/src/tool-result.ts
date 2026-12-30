/**
 * Caps tool output before it is stored or sent back to the model, using the
 * same truncation Think applies to older tool results: strings end in a
 * `[truncated N chars]` marker and structured results keep their shape.
 * Ported from Tern `src/agent/tern.ts`.
 */
import { truncateOlderMessages } from 'agents/chat'
import { redact } from './redact'

const EMPTY_SECRETS: readonly string[] = []
const MIN_SECRET_LENGTH = 6

function normalizeSecrets(secrets: readonly (string | undefined)[]): readonly string[] {
	if (secrets.length === 0) return EMPTY_SECRETS
	let out: string[] | undefined
	for (let i = 0; i < secrets.length; i++) {
		const trimmed = secrets[i]?.trim()
		if (trimmed && trimmed.length >= MIN_SECRET_LENGTH) {
			if (!out) out = []
			out.push(trimmed)
		}
	}
	return out ?? EMPTY_SECRETS
}

function redactToolResultInner(
	output: unknown,
	secrets: readonly string[],
	copies: WeakMap<object, unknown> | undefined,
): unknown {
	if (typeof output === 'string') return redact(output, secrets)
	if (output === null || typeof output !== 'object') return output
	if (
		output instanceof Date ||
		output instanceof RegExp ||
		output instanceof ArrayBuffer ||
		ArrayBuffer.isView(output)
	) {
		return output
	}
	if (output instanceof URL) return redact(output.toString(), secrets)
	if (output instanceof Headers) {
		const lines: string[] = []
		output.forEach((value, key) => {
			lines.push(`${key}: ${redact(value, secrets)}`)
		})
		return lines.join('\n')
	}
	const seen = copies ?? new WeakMap<object, unknown>()
	if (seen.has(output)) return seen.get(output)
	/** Remembers the copy before it is filled, so that a reference back to it is found. */
	const remember = <T extends object>(copy: T): T => {
		seen.set(output, copy)
		return copy
	}
	if (Array.isArray(output)) {
		const copy = remember<unknown[]>([])
		for (const item of output) copy.push(redactToolResultInner(item, secrets, seen))
		return copy
	}
	if (output instanceof Error) {
		const copy = remember(
			Object.create(Object.getPrototypeOf(output)) as Error & Record<string, unknown>,
		)
		Object.defineProperty(copy, 'name', {
			value: output.name,
			configurable: true,
			writable: true,
			enumerable: false,
		})
		Object.defineProperty(copy, 'message', {
			value: redact(output.message, secrets),
			configurable: true,
			writable: true,
			enumerable: false,
		})
		if (output.stack) {
			Object.defineProperty(copy, 'stack', {
				value: redact(output.stack, secrets),
				configurable: true,
				writable: true,
				enumerable: false,
			})
		}
		if ('cause' in output && output.cause !== undefined) {
			Object.defineProperty(copy, 'cause', {
				value: redactToolResultInner(output.cause, secrets, seen),
				configurable: true,
				writable: true,
				enumerable: false,
			})
		}
		for (const [key, value] of Object.entries(output)) {
			if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') continue
			copy[key] = redactToolResultInner(value, secrets, seen)
		}
		return copy
	}
	if (output instanceof Map) {
		const copy = remember(new Map<unknown, unknown>())
		for (const [k, v] of output)
			copy.set(redactToolResultInner(k, secrets, seen), redactToolResultInner(v, secrets, seen))
		return copy
	}
	if (output instanceof Set) {
		const copy = remember(new Set<unknown>())
		for (const v of output) copy.add(redactToolResultInner(v, secrets, seen))
		return copy
	}
	const out = remember<Record<string, unknown>>({})
	for (const [key, value] of Object.entries(output)) {
		out[key] = redactToolResultInner(value, secrets, seen)
	}
	return out
}

/**
 * Recursively scrubs secrets from a tool output before it is capped or stored
 * in DO SQLite session history. Preserves the shape of structured results: an object that appears
 * more than once, or contains itself, is its one redacted copy everywhere.
 */
export function redactToolResult(
	output: unknown,
	secrets: readonly (string | undefined)[] = [],
	copies?: WeakMap<object, unknown>,
): unknown {
	return redactToolResultInner(output, normalizeSecrets(secrets), copies)
}

export function capToolResult(output: unknown, maxChars: number): unknown {
	if (
		output === null ||
		output === undefined ||
		typeof output === 'boolean' ||
		typeof output === 'number'
	) {
		return output
	}
	if (typeof output === 'string' && output.length <= maxChars) {
		return output
	}
	const [message] = truncateOlderMessages(
		[
			{
				id: 'tool-result',
				role: 'assistant',
				parts: [
					{
						type: 'dynamic-tool',
						toolName: 'tool',
						toolCallId: 'tool-result',
						state: 'output-available',
						input: {},
						output,
					},
				],
			},
		],
		{ keepRecent: 0, maxToolOutputChars: maxChars, maxTextChars: Number.POSITIVE_INFINITY },
	)
	return (message?.parts[0] as { output: unknown } | undefined)?.output
}
