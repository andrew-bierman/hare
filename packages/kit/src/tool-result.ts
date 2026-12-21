/**
 * Caps tool output before it is stored or sent back to the model, using the
 * same truncation Think applies to older tool results: strings end in a
 * `[truncated N chars]` marker and structured results keep their shape.
 * Ported from Tern `src/agent/tern.ts`.
 */
import { truncateOlderMessages } from 'agents/chat'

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
