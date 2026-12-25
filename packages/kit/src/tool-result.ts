/**
 * Caps tool output before it is stored or sent back to the model, using the
 * same truncation Think applies to older tool results: strings end in a
 * `[truncated N chars]` marker and structured results keep their shape.
 * Ported from Tern `src/agent/tern.ts`.
 */
import { truncateOlderMessages } from 'agents/chat'
import { redact } from './redact'

/**
 * Recursively scrubs secrets from a tool output before it is capped or stored
 * in DO SQLite session history. Preserves the shape of structured results: an object that appears
 * more than once, or contains itself, is its one redacted copy everywhere.
 */
export function redactToolResult(
	output: unknown,
	secrets: readonly (string | undefined)[] = [],
	copies = new WeakMap<object, unknown>(),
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
	if (copies.has(output)) return copies.get(output)
	/** Remembers the copy before it is filled, so that a reference back to it is found. */
	const remember = <T extends object>(copy: T): T => {
		copies.set(output, copy)
		return copy
	}
	if (Array.isArray(output)) {
		const copy = remember<unknown[]>([])
		for (const item of output) copy.push(redactToolResult(item, secrets, copies))
		return copy
	}
	if (output instanceof URL) return redact(output.toString(), secrets)
	if (output instanceof Headers) {
		const lines: string[] = []
		output.forEach((value, key) => {
			lines.push(`${key}: ${redact(value, secrets)}`)
		})
		return lines.join('\n')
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
				value: redactToolResult(output.cause, secrets, copies),
				configurable: true,
				writable: true,
				enumerable: false,
			})
		}
		for (const [key, value] of Object.entries(output)) {
			if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') continue
			copy[key] = redactToolResult(value, secrets, copies)
		}
		return copy
	}
	if (output instanceof Map) {
		const copy = remember(new Map<unknown, unknown>())
		for (const [k, v] of output)
			copy.set(redactToolResult(k, secrets, copies), redactToolResult(v, secrets, copies))
		return copy
	}
	if (output instanceof Set) {
		const copy = remember(new Set<unknown>())
		for (const v of output) copy.add(redactToolResult(v, secrets, copies))
		return copy
	}
	const out = remember<Record<string, unknown>>({})
	for (const [key, value] of Object.entries(output)) {
		out[key] = redactToolResult(value, secrets, copies)
	}
	return out
}

export function capToolResult(output: unknown, maxChars: number): unknown {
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
