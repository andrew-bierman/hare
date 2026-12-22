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
 * in DO SQLite session history. Preserves the shape of structured results.
 */
export function redactToolResult(
	output: unknown,
	secrets: readonly (string | undefined)[] = [],
	seen = new WeakSet<object>(),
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
	if (seen.has(output)) return output
	seen.add(output)
	if (Array.isArray(output)) return output.map((item) => redactToolResult(item, secrets, seen))
	if (output instanceof Error) {
		const copy = new Error(redact(output.message, secrets))
		copy.name = output.name
		if (output.stack) copy.stack = redact(output.stack, secrets)
		if ('cause' in output && output.cause !== undefined) {
			copy.cause = redactToolResult(output.cause, secrets, seen)
		}
		return copy
	}
	if (output instanceof Map) {
		return new Map(
			Array.from(output.entries(), ([k, v]) => [
				redactToolResult(k, secrets, seen),
				redactToolResult(v, secrets, seen),
			]),
		)
	}
	if (output instanceof Set) {
		return new Set(Array.from(output.values(), (v) => redactToolResult(v, secrets, seen)))
	}
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(output)) {
		out[key] = redactToolResult(value, secrets, seen)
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
