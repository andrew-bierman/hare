// Maps raw technical error strings from tool calls, background runs, and sub-agents
// to a short sentence an everyday user can act on. Raw text stays behind "Details".

export const DEFAULT_PLAIN_ERROR = "That step didn't work."

const ERROR_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
	{
		pattern:
			/no\s*such\s*tool|unavailable\s+tool|unknown\s+tool|tool\s+['"`]?[\w.-]+['"`]?\s+(?:not\s+found|is\s+not\s+available|does\s+not\s+exist)/i,
		message: "I tried to use something I don't have. Try asking another way.",
	},
	{
		pattern:
			/invalid\s*tool\s*input|invalid\s+(?:input|argument|arguments|parameter|parameters)|schema\s+validation|zod\s*error|validation\s+failed/i,
		message: "The details for that step didn't look right. Try asking again.",
	},
	{
		pattern:
			/time[d\s-]*out|deadline\s+exceeded|\b408\b|\b504\b|gateway\s+timeout|request\s+aborted|aborterror/i,
		message: 'That took too long. Try again.',
	},
	{
		pattern: /rate[\s-]*limit|too\s+many\s+requests|\b429\b/i,
		message: 'Too many requests right now. Try again in a moment.',
	},
	{
		pattern:
			/quota|insufficient\s+credits?|out\s+of\s+credits?|billing|credit\s+balance|usage\s+limit\s+exceeded/i,
		message: 'That ran out of allowance. Check your usage settings.',
	},
	{
		pattern:
			/\b401\b|\b403\b|unauthorized|forbidden|permission\s+denied|access\s+denied|auth(?:entication|orization)?\s+required|invalid\s+api[\s-]*key|missing\s+(?:api\s+)?key|token\s+expired/i,
		message: 'That needs permission or a sign-in before it can run.',
	},
	{
		pattern:
			/network\s+error|fetch\s+failed|econnrefused|econnreset|enotfound|etimedout|socket\s+(?:hang\s+up|closed)|connection\s+(?:closed|refused|reset|lost)|websocket|offline/i,
		message: "I couldn't connect. Try again in a moment.",
	},
	{
		pattern: /\b404\b|not\s+found|no\s+such\s+file|enoent/i,
		message: "I couldn't find what I needed.",
	},
]

/** Returns a short, calm everyday sentence for a raw technical error string. */
export function plainError(raw: string | undefined): string {
	if (!raw) return DEFAULT_PLAIN_ERROR
	const trimmed = raw.trim()
	if (!trimmed) return DEFAULT_PLAIN_ERROR

	for (const { pattern, message } of ERROR_PATTERNS) {
		if (pattern.test(trimmed)) return message
	}

	return DEFAULT_PLAIN_ERROR
}
