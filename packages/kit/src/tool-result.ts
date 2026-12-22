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
	if (seen.has(output)) return output
	seen.add(output)
	if (Array.isArray(output)) return output.map((item) => redactToolResult(item, secrets, seen))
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
