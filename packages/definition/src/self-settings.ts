import { byokProviderOf } from './sampling'
import { type AgentDefinition, AgentDefinitionV1 } from './schema'

/** Reads the agent's own settings, the models it could use, and its saved versions. */
export const SELF_SETTINGS_READ_TOOL = 'hare_settings'
/** Changes the agent's own settings or restores a version; a member approves every call. */
export const SELF_SETTINGS_WRITE_TOOL = 'hare_change_settings'

export const SELF_SETTINGS_LABEL = 'Change its own settings'
export const SELF_SETTINGS_HINT =
	"Ask the agent to change its own instructions, model, voice and similar settings, using Hare's own tools. Every change waits for your approval in chat and saves a version you can restore. It cannot loosen approvals, turn tools on, add servers, or raise its spend cap."

/**
 * - `set`: any valid value.
 * - `off`: may only be turned off.
 * - `lower`: may only go down.
 * - `model`: any model, except moving from one hare bills (and caps) to one on the organization's own key,
 *   which no spend cap covers.
 */
type SelfEditRule = 'set' | 'off' | 'lower' | 'model'

/**
 * What an agent may change about itself. Everything else is refused, so a setting added later is protected
 * until it is listed here. Left out on purpose: approvals, MCP servers, sub-agents, workflows, schedules,
 * tracing, background tools, step limits, voice models, and every way to raise spend.
 */
export const SELF_EDITABLE: Readonly<Record<string, SelfEditRule>> = {
	name: 'set',
	description: 'set',
	persona: 'set',
	instructions: 'set',
	'model.id': 'model',
	'model.fallbackId': 'model',
	'model.reasoningEffort': 'set',
	'model.requestTimeoutMs': 'set',
	'model.sampling': 'set',
	'model.providerOptions': 'set',
	memory: 'set',
	blocks: 'set',
	session: 'set',
	'loop.stallTimeoutMs': 'set',
	'loop.messageConcurrency': 'set',
	'loop.sendReasoning': 'set',
	'tools.toolSearch': 'set',
	'tools.webSearch': 'off',
	'tools.webFetch': 'off',
	'tools.reminders': 'off',
	'tools.historySearch': 'off',
	'tools.workspace': 'off',
	'tools.codeExecution': 'off',
	'tools.browser': 'off',
	'tools.selfSettings': 'off',
	'tools.browserEngine': 'set',
	'tools.maxResultChars': 'set',
	'voice.turnInstructions': 'set',
	'voice.replySpeech': 'set',
	'voice.plainSpeech': 'set',
	'voice.keyterms': 'set',
	'voice.minTranscriptChars': 'set',
	'voice.tts.speaker': 'set',
	'voice.live.speaker': 'set',
	'limits.dailyCapUsd': 'lower',
	responseSchema: 'set',
	timezone: 'set',
}

/** One setting to change. Without a `value` the setting goes back to its default. */
export interface SelfSettingsChange {
	path: string
	value?: unknown
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const at = (value: unknown, path: string): unknown =>
	path.split('.').reduce<unknown>((o, key) => (isObject(o) ? o[key] : undefined), value)

/** Sets, or with `undefined` removes, a setting inside groups that already exist. False when they do not. */
function put(target: Json, path: string, value: unknown): boolean {
	if (!/^[A-Za-z]\w*(\.[A-Za-z]\w*)*$/.test(path)) return false
	const keys = path.split('.')
	const last = keys.pop()!
	let parent: Json = target
	for (const key of keys) {
		const next = Object.hasOwn(parent, key) ? parent[key] : undefined
		if (!isObject(next)) return false
		parent = next
	}
	if (value === undefined) delete parent[last]
	else parent[last] = value
	return true
}

/** The settings that differ, as dotted paths. A list counts as one setting. */
export function changedSettings(before: unknown, after: unknown, prefix = ''): string[] {
	if (isObject(before) && isObject(after)) {
		return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
			changedSettings(before[key], after[key], prefix ? `${prefix}.${key}` : key),
		)
	}
	return JSON.stringify(before) === JSON.stringify(after) ? [] : [prefix]
}

/** Why the agent may not make this one difference itself, or null when it may. */
function refusal(path: string, before: unknown, after: unknown): string | null {
	const rule = Object.entries(SELF_EDITABLE).find(
		([allowed]) => path === allowed || path.startsWith(`${allowed}.`),
	)?.[1]
	switch (rule) {
		case 'set':
			return null
		case 'off':
			return after === false ? null : `${path} can only be turned off from chat`
		case 'lower':
			return typeof before === 'number' && typeof after === 'number' && after < before
				? null
				: `${path} can only be lowered from chat`
		case 'model':
			return typeof after === 'string' &&
				byokProviderOf(after) !== null &&
				(typeof before !== 'string' || byokProviderOf(before) === null)
				? `${path}: "${after}" runs on the organization's own provider key, which the spend cap does not cover`
				: null
		default:
			return `${path} cannot be changed from chat`
	}
}

export type SelfSettingsResult =
	{ ok: true; definition: AgentDefinition; changed: string[] } | { ok: false; problem: string }

/**
 * Applies an agent's requested changes to its own definition. The rules are checked on the difference between
 * the two whole definitions, not on the paths asked for, so replacing a group cannot slip a protected
 * setting through.
 */
export function applySelfChanges(
	current: AgentDefinition,
	changes: readonly SelfSettingsChange[],
): SelfSettingsResult {
	const next = structuredClone(current) as unknown as Json
	for (const { path, value } of changes) {
		if (!put(next, path, value)) return { ok: false, problem: `There is no setting "${path}".` }
	}
	const parsed = AgentDefinitionV1.safeParse(next)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		return {
			ok: false,
			problem: `${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
		}
	}
	const changed = changedSettings(current, parsed.data)
	const problems = changed.flatMap(
		(path) => refusal(path, at(current, path), at(parsed.data, path)) ?? [],
	)
	if (problems.length > 0)
		return {
			ok: false,
			problem: `${problems.join('; ')}. An owner or admin can do it in this agent's Settings.`,
		}
	return { ok: true, definition: parsed.data, changed }
}

/** An earlier version with every setting the agent may not change itself kept as it is now (`kept`). */
export function selfRestorable(current: AgentDefinition, earlier: AgentDefinition) {
	const next = structuredClone(earlier) as unknown as Json
	const kept = changedSettings(current, earlier).filter(
		(path) => refusal(path, at(current, path), at(earlier, path)) !== null,
	)
	for (const path of kept) put(next, path, at(current, path))
	const parsed = AgentDefinitionV1.safeParse(next)
	return parsed.success
		? {
				ok: true as const,
				definition: parsed.data,
				kept,
				changed: changedSettings(current, parsed.data),
			}
		: { ok: false as const, problem: 'That version no longer fits the current settings.' }
}

/** The definition as the model may read it: server and collector addresses without paths or credentials. */
export function selfReadable(def: AgentDefinition) {
	const host = (url: string) => {
		try {
			return new URL(url).host
		} catch {
			return 'unknown'
		}
	}
	const { endpoint } = def.tracing
	return {
		...def,
		mcp: { ...def.mcp, servers: def.mcp.servers.map((s) => ({ ...s, url: host(s.url) })) },
		tracing: { ...def.tracing, endpoint: endpoint && host(endpoint) },
	}
}
