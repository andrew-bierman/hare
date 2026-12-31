/**
 * Shared browser-safe helpers for agent-authored `/slug` markdown skills:
 * slug normalization & validation, leading `/slug` chat invocation parsing, concise system-prompt
 * formatting, 90-day inactivity checks, and slash-menu filtering.
 *
 * Zero Workers, Node, or AI SDK imports so `hare-web` components and `@hare/data` / `@hare/core` /
 * `hare-agents` all share one source of truth.
 */

export const SKILL_STATUSES = ['active', 'archived'] as const
export type SkillStatus = (typeof SKILL_STATUSES)[number]

export const SKILL_AUTHORS = ['agent', 'user'] as const
export type SkillAuthor = (typeof SKILL_AUTHORS)[number]

/** Valid kebab-case skill slug (without leading `/`), compatible with `agents/skills` naming. */
export const SKILL_SLUG_REGEX = /^[a-z][a-z0-9-]{0,47}$/

/** Unused skills are archived automatically after 90 days of inactivity. */
export const SKILL_ARCHIVE_AFTER_DAYS = 90
export const SKILL_ARCHIVE_AFTER_MS = SKILL_ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000

export const SKILL_LIMITS = {
	maxSlugChars: 48,
	maxTitleChars: 80,
	maxDescriptionChars: 200,
	maxBodyChars: 16_000,
	maxActivePerAgent: 50,
	maxPromptListed: 30,
} as const

export interface SkillSummary {
	slug: string
	title: string
	description: string
	status?: SkillStatus
}

export interface SkillDetail extends SkillSummary {
	body: string
}

export interface ParsedSkillInvocation {
	slug: string
	args: string
}

const WHITESPACE_RUN_RE = /\s+/g
const WHITESPACE_CHAR_RE = /\s/
const ATTR_ESCAPE_RE = /[&<>"]/g
const INVOKED_SKILL_CLOSE_RE = /<(?=\/\s*invoked_skill)/gi

/** Normalizes user/model input into a lowercase kebab-case slug (stripping leading `/`). */
export function normalizeSkillSlug(raw: string): string {
	const lower = raw.toLowerCase()
	let out = ''
	let needsDash = false
	for (let i = 0; i < lower.length; i++) {
		const code = lower.charCodeAt(i)
		if ((code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39)) {
			if (needsDash && out.length > 0) out += '-'
			needsDash = false
			out += lower[i]
		} else if (out.length > 0) {
			needsDash = true
		}
	}
	return out
}

export function isValidSkillSlug(slug: string): boolean {
	return SKILL_SLUG_REGEX.test(slug)
}

function toEpochMs(value: Date | number | string | null | undefined): number | null {
	if (value === null || value === undefined) return null
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (value instanceof Date) return value.getTime()
	const parsed = Date.parse(value)
	return Number.isFinite(parsed) ? parsed : null
}

/**
 * Whether an active skill has been inactive for at least `maxIdleMs` (default 90 days).
 * Uses `max(lastUsedAt, updatedAt)` so a freshly created or reactivated skill gets a full window
 * while a skill untouched for 90 days since its last use or save is eligible for archival.
 */
export function isSkillStale(
	skill: {
		lastUsedAt: Date | number | string | null | undefined
		updatedAt: Date | number | string
	},
	now = Date.now(),
	maxIdleMs = SKILL_ARCHIVE_AFTER_MS,
): boolean {
	const lastUsed = toEpochMs(skill.lastUsedAt) ?? 0
	const updated = toEpochMs(skill.updatedAt) ?? 0
	const lastActivity = Math.max(lastUsed, updated)
	return now - lastActivity >= maxIdleMs
}

/**
 * Parses a leading `/slug` command from a chat message.
 * Rejects path-like tokens with extra slashes (e.g. `/api/v1/agents`, `/etc/hosts`) so normal
 * paths are never mistaken for a skill invocation.
 */
export function parseSkillInvocation(text: string): ParsedSkillInvocation | null {
	const trimmed = text.trim()
	if (!trimmed.startsWith('/')) return null
	const wsIndex = trimmed.search(WHITESPACE_CHAR_RE)
	const rawToken = wsIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, wsIndex)
	// Reject empty tokens and filesystem/API paths or URLs like `/etc/hosts` or `/api/v1`.
	if (!rawToken || rawToken.includes('/')) return null
	const slug = normalizeSkillSlug(rawToken)
	if (!isValidSkillSlug(slug)) return null
	return {
		slug,
		args: wsIndex === -1 ? '' : trimmed.slice(wsIndex + 1).trim(),
	}
}

/** One line of free text, so a title or description with a newline cannot add lines of its own. */
function oneLine(value: string): string {
	return value.replace(WHITESPACE_RUN_RE, ' ').trim()
}

/** Escapes a value for a double-quoted attribute of the invoked-skill envelope. */
function escapeAttribute(value: string): string {
	return value.replace(ATTR_ESCAPE_RE, (character) => `&#${character.charCodeAt(0)};`)
}

/** Formats active skills concisely for the agent's system prompt; returns `''` when none exist. */
export function formatSkillsPromptSection(
	skills: readonly SkillSummary[],
	options: { maxListed?: number } = {},
): string {
	if (skills.length === 0) return ''
	const maxListed = options.maxListed ?? SKILL_LIMITS.maxPromptListed
	const shown = skills.slice(0, maxListed)
	const lines = [
		'## Saved skills',
		'Reusable markdown workflows saved for this agent (users can trigger them with `/slug`, or you can read one with `list_skills` when relevant):',
		...shown.map(
			(skill) => `- \`/${skill.slug}\` (${oneLine(skill.title)}): ${oneLine(skill.description)}`,
		),
	]
	if (skills.length > shown.length) {
		lines.push(
			`- …and ${skills.length - shown.length} more. Call \`list_skills\` to see all saved skills.`,
		)
	}
	lines.push(
		'Use `save_skill` to save/update reusable workflows, `list_skills` to inspect a skill body, and `archive_skill` to retire unused ones.',
	)
	return lines.join('\n')
}

/** Formats the full markdown instructions injected into the turn when a user invokes `/slug`. */
export function formatInvokedSkillPrompt(options: { skill: SkillDetail; args: string }): string {
	const { skill, args } = options
	const requestLine = args
		? `User request for /${skill.slug}: ${args}`
		: `Run the /${skill.slug} skill now.`
	// A title or body that spells the markup would end the envelope early, or read as attributes of its own.
	const trimmedBody = skill.body.trim()
	const body = trimmedBody.includes('<')
		? trimmedBody.replace(INVOKED_SKILL_CLOSE_RE, '<\\')
		: trimmedBody
	return [
		`<invoked_skill slug="${escapeAttribute(skill.slug)}" title="${escapeAttribute(skill.title)}">`,
		body,
		'</invoked_skill>',
		'',
		requestLine,
	].join('\n')
}

/**
 * Matches active skills against a draft chat input for `/slug` slash-command autocomplete.
 * Returns `null` unless the draft is currently typing a leading `/...` token (no whitespace yet).
 */
export function filterSkillsForSlashQuery<T extends SkillSummary>(
	skills: readonly T[],
	input: string,
): { query: string; matches: T[] } | null {
	if (!input.startsWith('/')) return null
	// Close autocomplete once the user has typed whitespace or a nested path slash.
	if (WHITESPACE_CHAR_RE.test(input) || input.indexOf('/', 1) !== -1) return null
	const query = input.slice(1).toLowerCase()
	if (!query) return { query, matches: [...skills] }
	const matches = skills.filter(
		(skill) =>
			skill.slug.toLowerCase().includes(query) ||
			skill.title.toLowerCase().includes(query) ||
			skill.description.toLowerCase().includes(query),
	)
	return { query, matches }
}
