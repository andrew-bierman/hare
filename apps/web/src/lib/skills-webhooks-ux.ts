// Pure filtering, stats, and Standard Webhooks test-snippet helpers for AgentSkills and AgentWebhooks.

export type SkillAuthorFilter = 'all' | 'agent' | 'user'

export interface FilterableSkill {
	readonly slug: string
	readonly command: string
	readonly title: string
	readonly description: string
	readonly body: string
	readonly authoredBy: 'agent' | 'user'
}

export interface SkillAuthorCounts {
	readonly all: number
	readonly agent: number
	readonly user: number
}

/** Single-pass author breakdown for AgentSkills filter pills. */
export function countSkillsByAuthor(skills: readonly FilterableSkill[]): SkillAuthorCounts {
	let agent = 0
	let user = 0
	for (const skill of skills) {
		if (skill.authoredBy === 'agent') agent += 1
		else user += 1
	}
	return { all: skills.length, agent, user }
}

/** Case-insensitive skill filter across slug, command, title, description, body, and author. */
export function filterSkills<T extends FilterableSkill>(
	skills: readonly T[],
	options: {
		query: string
		author: SkillAuthorFilter
	},
): T[] {
	const needle = options.query.trim().toLowerCase()
	return skills.filter((skill) => {
		if (options.author !== 'all' && skill.authoredBy !== options.author) return false
		if (!needle) return true
		return (
			skill.slug.toLowerCase().includes(needle) ||
			skill.command.toLowerCase().includes(needle) ||
			skill.title.toLowerCase().includes(needle) ||
			skill.description.toLowerCase().includes(needle) ||
			skill.body.toLowerCase().includes(needle)
		)
	})
}

/** Counts lines and characters in a skill's markdown body for live editor stats. */
export function skillBodyStats(body: string): { lines: number; chars: number } {
	if (!body) return { lines: 0, chars: 0 }
	let lines = 1
	for (let i = 0; i < body.length; i++) {
		if (body.charCodeAt(i) === 10) lines += 1
	}
	return { lines, chars: body.length }
}

function escapeSingleQuotedShell(value: string): string {
	return value.replaceAll("'", "'\\''")
}

/**
 * Builds a POSIX shell Standard Webhooks (`whsec_...` + `v1,<base64>` HMAC-SHA256) test command
 * for the given endpoint URL. Uses a placeholder unless a freshly created/rotated secret is passed.
 */
export function buildWebhookCurlSnippet(options: {
	url: string
	secret?: string | null
	workflow?: string | null
	/** JSON body to sign; defaults to the ping/test event payload. */
	payload?: string
}): string {
	const safeUrl = escapeSingleQuotedShell(options.url)
	const secretValue = options.secret?.trim()
		? escapeSingleQuotedShell(options.secret.trim())
		: 'whsec_YOUR_WEBHOOK_SECRET'
	const eventName = options.workflow ? `workflow.${options.workflow}.test` : 'agent.ping'
	const payload =
		options.payload ?? JSON.stringify({ event: eventName, message: 'Hello from webhook test' })
	const safePayload = escapeSingleQuotedShell(payload)

	return [
		`SECRET='${secretValue}'`,
		`BODY='${safePayload}'`,
		'ID="msg_$(date +%s)"',
		'TS="$(date +%s)"',
		'RAW_KEY=$(printf "%s" "${SECRET#whsec_}" | base64 -d | xxd -p -c 256)',
		'SIG=$(printf "%s.%s.%s" "$ID" "$TS" "$BODY" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:$RAW_KEY" -binary | base64)',
		`curl -X POST '${safeUrl}' \\`,
		'  -H "Content-Type: application/json" \\',
		'  -H "webhook-id: $ID" \\',
		'  -H "webhook-timestamp: $TS" \\',
		'  -H "webhook-signature: v1,$SIG" \\',
		'  --data "$BODY"',
	].join('\n')
}
