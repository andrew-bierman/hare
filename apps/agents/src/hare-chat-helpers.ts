import type { AgentTurnRow } from '@hare/data'
import { type AgentDefinition, AgentDefinitionV1, type EffortSetting } from '@hare/definition'
import { API_CHANNEL, MAX_SEARCH_LIMIT, type TurnOrigin, UNSET_MODEL_ID } from '@hare/kit'
import type { ThinkSession } from '@cloudflare/think'
import type { Connection } from 'agents'
import type { AgentToolRunInfo } from 'agents/agent-tools'
import { z } from 'zod'
import type { ByokLeg } from './byok'
import { API_EVENT_CHANNEL } from './hare-chat-errors'

/** Prices, markup, and selected model for one turn, read in beforeTurn; every charge in the turn uses them. */
export interface TurnBilling {
	markupBps: number
	prices: Map<string, Record<string, number>>
	modelId: string
	/**
	 * Model ids resolved as BYOK legs this turn. Their steps are recorded (meter `byok_fee`, credential
	 * `byok`) at zero: the org's own provider or gateway bills them, hare does not.
	 */
	byokModelIds: Set<string>
	/** The turn's model runs on the org's own key, so neither the balance nor a spend cap gates it. */
	unbilled: boolean
	origin: TurnOrigin
}

/** Idle timeout after which an inactive voice call is ended automatically. */
export const VOICE_IDLE_MS = 2 * 60 * 1000

/** What `beforeCallStart` settled for a call that has not started yet. */
export interface CallSetup {
	sttModel?: string
	/** The org's decrypted key, until `createTranscriber` takes it. */
	byok?: ByokLeg
}

/** A voice call in progress: timing, idle timer, socket reference, and what it will be charged for. */
export interface CallMeter {
	startedAt: number
	lastActivity: number
	/** Fixed for the call: its transcriber is never swapped, whatever is saved meanwhile. */
	sttModel: string
	/** Characters spoken per TTS model, since a saved change applies from the next reply. */
	ttsChars: Map<string, number>
	connection: Connection
	idleTimer: ReturnType<typeof setTimeout> | undefined
}

/** Per-session compaction control: explicit `compact()` calls run now; append-triggered auto-compaction defers. */
export interface CompactionControl {
	rawCompact: ThinkSession['compact']
	allowed: Set<symbol>
	background?: Promise<void>
}

export interface Loaded {
	row: AgentTurnRow & { versionId: string; versionNumber: number }
	def: AgentDefinition
	/** The effort each of the definition's models is sent (L1, L2). */
	efforts: Record<string, EffortSetting>
	/** Context windows from `model_catalog` for clamping `maxOutputTokens` per leg. */
	contextWindows: Record<string, number | null>
}

export type ReminderPayload = { description: string }

/** The schedule callback reminders run; platform schedules use others and stay out of the model's reach. */
export const REMINDER_CALLBACK = 'runReminder'
export const VOICE_CHANNEL = 'voice'
/** `metadata.source` of the message that carries a background task's result. */
export const TASK_MESSAGE_SOURCE = 'task'
/** How long a finished sub-agent run (and its facet) is kept for the transcript. */
export const TASK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** An isolated run that a schedule or webhook started. A channel is stored with its turn, so recovery keeps it. */
export function isApiChannel(channel: string | undefined): boolean {
	return channel === API_CHANNEL || channel === API_EVENT_CHANNEL
}

/** The OAuth popup closes itself; the settings page learns the outcome from the MCP update broadcast. */
export const OAUTH_DONE_PAGE =
	'<!doctype html><meta charset="utf-8"><title>Connected</title><p>Connected. You can close this window.</p><script>window.close()</script>'

/** Tool names Think adds for the workspace sandbox. */
export const WORKSPACE_TOOL_NAMES = new Set([
	'read',
	'ls',
	'find',
	'grep',
	'write',
	'edit',
	'delete',
	'exec',
	'publish',
])

/** The line Think's capability block adds when workspace tools are in the turn's tool set. */
export const WORKSPACE_CAPABILITY_LINE =
	'- You can inspect and edit the agent workspace using the available file tools.\n'

/** Switchable tools that go into the tool-search catalog when enabled. */
export const CATALOG_TOOL_NAMES = new Set([
	'web_search',
	'web_fetch',
	'schedule_reminder',
	'list_reminders',
	'cancel_reminder',
	'browser',
	...WORKSPACE_TOOL_NAMES,
])

/** Schema defaults, for the moments before the agent's own definition has been read. */
export const DEFAULTS = AgentDefinitionV1.parse({
	name: 'default',
	model: { id: UNSET_MODEL_ID },
	instructions: '',
})

export const LAST_STEP_NOTE =
	'No more tools can run in this turn, so do not call one. Write your final reply now from the results above, in the format this conversation asks for. If something is still left to do, say what.'

/** Sent when the turn's outbound subrequest budget is spent so the reserved headroom finishes the reply cleanly. */
export const BUDGET_EXHAUSTED_NOTE =
	'This turn has reached its outbound subrequest budget (remaining headroom is reserved for your final reply). Do not call any more tools; write your final answer now from the information already gathered, and note anything left unfinished.'

/** Storage key of the context block versions the thread's prompt was last rendered from. */
export const RENDERED_BLOCKS_KEY = 'hare:rendered-context-blocks'

/** Hoisted static Zod schemas for built-in tools (avoids per-turn schema object construction). */
export const SEARCH_HISTORY_INPUT_SCHEMA = z.object({
	query: z.string().describe('Word or phrase to find'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_SEARCH_LIMIT)
		.optional()
		.describe('Most matches to return; default 10'),
})

export const STOP_TASK_INPUT_SCHEMA = z.object({ runId: z.string().min(1) })
export const LIST_REMINDERS_INPUT_SCHEMA = z.object({})
export const CANCEL_REMINDER_INPUT_SCHEMA = z.object({ id: z.string() })

export const TOOL_STATUS_INPUT_SCHEMA = z.object({
	handleId: z.string().min(1).describe('The handleId returned when the background tool started'),
})

export const TOOL_CANCEL_INPUT_SCHEMA = z.object({
	handleId: z.string().min(1).describe('The handleId of the background tool run to cancel'),
})

const STT_MINUTE_RE = /minute/i
const STT_SECOND_RE = /second/i
const TTS_1K_CHAR_RE = /1k char/i
const TTS_CHAR_RE = /char/i

/** The catalog's voice price as micro-USD per `per` units of the meter, from its unit text. */
export function voiceRate(price: Record<string, number> | undefined, kind: 'stt' | 'tts') {
	if (!price) return undefined
	for (const [unit, micro] of Object.entries(price)) {
		if (kind === 'stt' && STT_MINUTE_RE.test(unit)) return { price: micro, per: 60 }
		if (kind === 'stt' && STT_SECOND_RE.test(unit)) return { price: micro, per: 1 }
		if (kind === 'tts' && TTS_1K_CHAR_RE.test(unit)) return { price: micro, per: 1_000 }
		if (kind === 'tts' && TTS_CHAR_RE.test(unit)) return { price: micro, per: 1 }
	}
	return undefined
}

/** What a failed MCP tool call said. */
export function toolErrorText(result: { content?: unknown }): string {
	const [first] = (result.content ?? []) as Array<{ type: string; text?: string }>
	return (first?.type === 'text' && first.text) || 'Tool call failed'
}

/** The sign-in URL comes from the MCP server's own metadata: pass on https URLs only, never `javascript:`. */
export function httpsOnly(url: string | null | undefined): string | null {
	if (!url) return null
	const trimmed = url.trimStart()
	if (trimmed.length < 6 || trimmed.slice(0, 6).toLowerCase() !== 'https:') return null
	try {
		return new URL(url).protocol === 'https:' ? url : null
	} catch {
		return null
	}
}

export function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return typeof (value as AsyncIterable<unknown> | null)?.[Symbol.asyncIterator] === 'function'
}

/** The sub-agent or worker a run was started for. */
export function taskName(run: AgentToolRunInfo): string {
	const name = (run.display as { name?: unknown } | undefined)?.name
	return typeof name === 'string' ? name : 'sub-agent'
}

export function summarizeAsyncToolOutput(output: unknown): string {
	if (typeof output === 'string') return output
	try {
		return JSON.stringify(output, null, 2)
	} catch {
		return String(output)
	}
}

export function parseVoiceControl(raw: string): { type: string; text?: unknown } | null {
	const trimmed = raw.trimStart()
	if (!trimmed.startsWith('{') || (!trimmed.includes('"type"') && !trimmed.includes('\\u'))) {
		return null
	}
	try {
		const parsed = JSON.parse(raw) as unknown
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			!Array.isArray(parsed) &&
			'type' in parsed &&
			typeof parsed.type === 'string'
		) {
			return parsed as { type: string; text?: unknown }
		}
		return null
	} catch {
		return null
	}
}
