// Native tools and turn-prompt wiring that work for every Hare agent regardless of whether
// Workspace (`tools.workspace`) or Code Mode (`tools.codeExecution`) is enabled:
// 1. `read_tool_output`: inspect persisted large tool outputs from DO SQLite by offset/limit,
//    line range, or substring query.
// 2. `save_skill` / `list_skills` / `archive_skill`: agent-authored `/slug` markdown skills in D1,
//    concisely listed in the system prompt and expanded on `/slug` chat invocations.
import {
	type AgentSkillRow,
	archiveAgentSkill,
	archiveStaleAgentSkills,
	type Db,
	getAgentSkill,
	listAgentSkills,
	saveAgentSkill,
	touchAgentSkillUsed,
} from '@hare/data'
import {
	DEFAULT_READ_TOOL_OUTPUT_CHARS,
	formatInvokedSkillPrompt,
	isSkillStale,
	MAX_READ_TOOL_OUTPUT_CHARS,
	parseSkillInvocation,
	READ_TOOL_OUTPUT_TOOL_NAME,
	readToolOutputSlice,
	redact,
	SKILL_LIMITS,
	type ToolOutputVault,
} from '@hare/kit'
import { type ModelMessage, type ToolSet, tool } from 'ai'
import { z } from 'zod'
import { describeError } from './describe-error'

export const SKILL_TOOL_NAMES = ['save_skill', 'list_skills', 'archive_skill'] as const

const READ_TOOL_OUTPUT_INPUT_SCHEMA = z.object({
	id: z.string().min(1).describe('Saved output handle (e.g. "to_...") or toolCallId'),
	offset: z.number().int().min(0).optional().describe('0-based character offset'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_READ_TOOL_OUTPUT_CHARS)
		.optional()
		.describe(`Maximum characters to return (default ${DEFAULT_READ_TOOL_OUTPUT_CHARS})`),
	startLine: z.number().int().min(1).optional().describe('1-based starting line number'),
	endLine: z.number().int().min(1).optional().describe('1-based inclusive ending line number'),
	query: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe('Case-insensitive substring to filter matching lines'),
})

const SAVE_SKILL_INPUT_SCHEMA = z.object({
	slug: z
		.string()
		.min(1)
		.max(SKILL_LIMITS.maxSlugChars + 1)
		.describe('Kebab-case slash command slug without leading /, e.g. "weekly-status"'),
	title: z
		.string()
		.min(1)
		.max(SKILL_LIMITS.maxTitleChars)
		.describe('Short human-readable skill title'),
	description: z
		.string()
		.min(1)
		.max(SKILL_LIMITS.maxDescriptionChars)
		.describe('Concise one-line summary shown in the system prompt and /slug picker'),
	body: z
		.string()
		.min(1)
		.max(SKILL_LIMITS.maxBodyChars)
		.describe('Full markdown instructions for running the skill'),
})

const LIST_SKILLS_INPUT_SCHEMA = z.object({
	slug: z
		.string()
		.min(1)
		.max(SKILL_LIMITS.maxSlugChars + 1)
		.optional()
		.describe('Optional slug (with or without leading /) to read the full markdown body'),
	includeArchived: z
		.boolean()
		.optional()
		.default(false)
		.describe('Include archived skills when listing'),
})

const ARCHIVE_SKILL_INPUT_SCHEMA = z.object({
	slug: z
		.string()
		.min(1)
		.max(SKILL_LIMITS.maxSlugChars + 1)
		.describe('Skill slug to archive (with or without leading /)'),
})

export interface SkillToolOwner {
	organizationId: string
	agentId: string
	userId: string
}

/** Builds the native `read_tool_output` tool over this thread's DO SQLite tool-output vault. */
export function createReadToolOutputTool(options: {
	vault: ToolOutputVault
	maxResultChars: () => number
}): ToolSet {
	return {
		[READ_TOOL_OUTPUT_TOOL_NAME]: tool({
			description:
				'Read part of a large tool output that was saved to durable storage when truncated. Pass the saved handle `id` (e.g. "to_...") or `toolCallId` from the truncated preview, with either character `offset`/`limit`, 1-based `startLine`/`endLine`, or a `query` substring filter.',
			inputSchema: READ_TOOL_OUTPUT_INPUT_SCHEMA,
			execute: async ({ id, offset, limit, startLine, endLine, query }) => {
				const record = options.vault.get(id)
				if (!record) {
					return { found: false, error: `No saved tool output found for "${id}".` }
				}
				const maxLimit = Math.min(Math.max(options.maxResultChars(), 1), MAX_READ_TOOL_OUTPUT_CHARS)
				return readToolOutputSlice({
					record,
					offset,
					limit,
					startLine,
					endLine,
					query,
					maxLimit,
				})
			},
		}),
	}
}

/** Builds the native `save_skill`, `list_skills`, and `archive_skill` tools backed by D1. */
export function createSkillTools(options: {
	db: () => Db
	owner: () => Promise<SkillToolOwner>
	secrets: () => readonly string[]
	scheduleBackground?: (task: Promise<unknown>) => void
	now?: () => number
}): ToolSet {
	const currentNow = () => options.now?.() ?? Date.now()
	return {
		save_skill: tool({
			description:
				'Save or update a reusable markdown skill for this agent, invocable in chat via `/slug`. Use when you establish a repeatable procedure or output template worth reusing across conversations. Re-saving an archived slug reactivates it.',
			inputSchema: SAVE_SKILL_INPUT_SCHEMA,
			execute: async ({ slug, title, description, body }) => {
				const owner = await options.owner()
				const secrets = options.secrets()
				const { skill, created, reactivated } = await saveAgentSkill(options.db(), {
					organizationId: owner.organizationId,
					agentId: owner.agentId,
					slug,
					title: redact(title, secrets),
					description: redact(description, secrets),
					body: redact(body, secrets),
					authoredBy: 'agent',
					createdBy: owner.userId,
					now: currentNow(),
				})
				return {
					slug: skill.slug,
					command: `/${skill.slug}`,
					title: skill.title,
					description: skill.description,
					status: skill.status,
					created,
					reactivated,
					updatedAt: skill.updatedAt.toISOString(),
				}
			},
		}),
		list_skills: tool({
			description:
				'List this agent’s saved markdown skills, or pass `slug` to read a specific skill’s full markdown body.',
			inputSchema: LIST_SKILLS_INPUT_SCHEMA,
			execute: async ({ slug, includeArchived }) => {
				const owner = await options.owner()
				const db = options.db()
				const now = currentNow()
				if (slug) {
					const found = await getAgentSkill(db, { agentId: owner.agentId, slug })
					if (!found) {
						return { found: false, error: `No skill named "${slug}" was found for this agent.` }
					}
					if (found.status === 'active' && !isSkillStale(found, now)) {
						await touchAgentSkillUsed(db, { agentId: owner.agentId, slug: found.slug, now })
					}
					return {
						found: true,
						skill: {
							slug: found.slug,
							command: `/${found.slug}`,
							title: found.title,
							description: found.description,
							body: found.body,
							status: found.status,
							lastUsedAt:
								found.status === 'active'
									? new Date(now).toISOString()
									: (found.lastUsedAt?.toISOString() ?? null),
							updatedAt: found.updatedAt.toISOString(),
						},
					}
				}
				const { skills, staleSlugs } = await listAgentSkills(db, {
					agentId: owner.agentId,
					status: includeArchived ? 'all' : 'active',
					excludeStale: !includeArchived,
					now,
				})
				if (staleSlugs.length > 0) {
					const sweep = archiveStaleAgentSkills(db, now, { agentId: owner.agentId }).catch(
						(error: unknown) =>
							console.error('Archiving stale skills failed', describeError(error)),
					)
					if (options.scheduleBackground) options.scheduleBackground(sweep)
					else await sweep
				}
				return {
					skills: skills.map((s) => ({
						slug: s.slug,
						command: `/${s.slug}`,
						title: s.title,
						description: s.description,
						status: s.status,
						lastUsedAt: s.lastUsedAt?.toISOString() ?? null,
						updatedAt: s.updatedAt.toISOString(),
					})),
				}
			},
		}),
		archive_skill: tool({
			description:
				'Archive a saved skill by slug so it is removed from the system prompt and `/slug` invocation. Unused skills are also archived automatically after 90 days.',
			inputSchema: ARCHIVE_SKILL_INPUT_SCHEMA,
			execute: async ({ slug }) => {
				const owner = await options.owner()
				const { skill, archived } = await archiveAgentSkill(options.db(), {
					agentId: owner.agentId,
					slug,
					now: currentNow(),
				})
				if (!archived || !skill) {
					return { archived: false, error: `No skill named "${slug}" was found for this agent.` }
				}
				return {
					archived: true,
					slug: skill.slug,
					command: `/${skill.slug}`,
					archivedAt: skill.archivedAt?.toISOString() ?? null,
				}
			},
		}),
	}
}

/**
 * Resolves a leading `/slug` invocation on the last user message of a turn.
 * Returns updated model messages (without mutating stored chat history) and the matched skill slug,
 * or `null` when the turn does not invoke an active skill.
 */
export async function applyInvokedSkillToTurnMessages(options: {
	db: Db
	agentId: string
	messages: ModelMessage[]
	activeSkills: readonly AgentSkillRow[]
	now?: number
}): Promise<{ messages: ModelMessage[]; invokedSlug: string } | null> {
	const { db, agentId, messages, activeSkills } = options
	if (activeSkills.length === 0 || messages.length === 0) return null

	let userIndex = -1
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.role === 'user') {
			userIndex = i
			break
		}
	}
	if (userIndex === -1) return null

	const target = messages[userIndex]
	if (!target || target.role !== 'user') return null

	const now = options.now ?? Date.now()
	if (typeof target.content === 'string') {
		const parsed = parseSkillInvocation(target.content)
		if (!parsed || target.content.includes('<invoked_skill ')) return null
		const skill = activeSkills.find((s) => s.slug === parsed.slug)
		if (!skill) return null
		await touchAgentSkillUsed(db, { agentId, slug: skill.slug, now })
		const next = [...messages]
		next[userIndex] = {
			...target,
			content: formatInvokedSkillPrompt({ skill, args: parsed.args }),
		}
		return { messages: next, invokedSlug: skill.slug }
	}

	if (!Array.isArray(target.content)) return null
	const textIndex = target.content.findIndex(
		(part) => part.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0,
	)
	if (textIndex === -1) return null
	const textPart = target.content[textIndex]
	if (!textPart || textPart.type !== 'text') return null

	const parsed = parseSkillInvocation(textPart.text)
	if (!parsed || textPart.text.includes('<invoked_skill ')) return null
	const skill = activeSkills.find((s) => s.slug === parsed.slug)
	if (!skill) return null
	await touchAgentSkillUsed(db, { agentId, slug: skill.slug, now })

	const nextContent = [...target.content]
	nextContent[textIndex] = {
		...textPart,
		text: formatInvokedSkillPrompt({ skill, args: parsed.args }),
	}
	const next = [...messages]
	next[userIndex] = { ...target, content: nextContent }
	return { messages: next, invokedSlug: skill.slug }
}
