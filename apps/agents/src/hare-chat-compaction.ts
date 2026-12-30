import type { ThinkSession } from '@cloudflare/think'
import { type AgentDefinition, effectiveCompaction } from '@hare/definition'
import { applySessionCompaction, boundSummaryRound } from '@hare/kit'
import { AgentContextProvider, type ContextConfig } from 'agents/context'
import { createCompactFunction } from 'agents/sessions'
import { contextBlockKey, seededBlockProvider } from './context-blocks'
import type { CompactionControl } from './hare-chat-helpers'

type ContextBlockAgent = ConstructorParameters<typeof AgentContextProvider>[0]

/** Builds the Think context blocks (`role`, optional `memory`, and declared blocks) from a definition. */
export function buildContextBlocks(options: {
	agent: ContextBlockAgent
	def: AgentDefinition
	sessionId: string
	readInstructions: () => Promise<string>
}): ContextConfig[] {
	const { agent, def, sessionId, readInstructions } = options
	const blocks: ContextConfig[] = [
		{
			label: 'role',
			description: "The agent's standing instructions, set by its owner",
			// Read per turn; a new version's instructions reach the next turn without breaking the cached prefix.
			provider: { get: readInstructions },
			whenChanged: 'remind',
		},
	]
	if (def.memory.enabled) {
		blocks.push({
			label: 'memory',
			description:
				'Durable facts about the user: people, projects, preferences. Keep it current; it outlasts the conversation history',
			maxTokens: def.memory.maxTokens,
		})
	}
	for (const block of def.blocks) {
		blocks.push({
			label: block.label,
			description: block.description,
			maxTokens: block.maxTokens,
			...(block.writable
				? block.initial && {
						provider: seededBlockProvider({
							store: new AgentContextProvider(
								agent,
								contextBlockKey({ label: block.label, sessionId }),
							),
							initial: block.initial,
						}),
					}
				: { provider: { get: () => Promise.resolve(block.initial) } }),
		})
	}
	return blocks
}

/**
 * Installs one wrapper per session: explicit `compact()` calls (overflow/proactive/background) are let
 * through to the compaction function; auto-compaction from an append is deferred instead.
 */
function getOrCreateCompactionControl(
	controls: WeakMap<ThinkSession, CompactionControl>,
	session: ThinkSession,
): CompactionControl {
	const existing = controls.get(session)
	if (existing) return existing
	const rawCompact = session.compact.bind(session)
	const control: CompactionControl = { rawCompact, allowed: new Set<symbol>() }
	controls.set(session, control)
	session.compact = async (leafId?: string | null) => {
		const token = Symbol('compact')
		control.allowed.add(token)
		try {
			return await rawCompact(leafId)
		} finally {
			control.allowed.delete(token)
		}
	}
	return control
}

/**
 * Summarizes a round at a time until nothing is left before the recent tail. Each round is stored as
 * it lands and is bounded by the summary timeout, so a failure keeps the progress made before it.
 */
async function compactInRounds(control: CompactionControl): Promise<void> {
	// Yield a task so the reply's commit and done frame settle before the summary model call starts.
	await new Promise<void>((resolve) => setTimeout(resolve, 0))
	let summarizedTo: string | undefined
	for (;;) {
		const token = Symbol('background-compact')
		control.allowed.add(token)
		try {
			const result = await control.rawCompact()
			if (!result || result.toMessageId === summarizedTo) return
			summarizedTo = result.toMessageId
		} finally {
			control.allowed.delete(token)
		}
	}
}

/** Runs an append-triggered compaction after the turn's reply is committed, visibly reported. */
function scheduleBackgroundCompaction(options: {
	control: CompactionControl
	waitUntil: (promise: Promise<unknown>) => void
	onCompactionError: (error: unknown) => void
	onHookError: (error: unknown) => void
}) {
	const { control, waitUntil, onCompactionError, onHookError } = options
	if (control.background) return
	const task = compactInRounds(control)
		.catch(onCompactionError)
		.finally(() => {
			control.background = undefined
		})
	control.background = task
	try {
		waitUntil(task)
	} catch (error) {
		onHookError(error)
	}
}

/**
 * Arms Think's native session compaction for this definition, or disarms every layer when the agent's
 * kill switch is off. Called at start and again whenever the active version changes, so a saved setting
 * applies from the next message.
 */
export function applyHareSessionCompaction(options: {
	controls: WeakMap<ThinkSession, CompactionControl>
	session: ThinkSession
	def: AgentDefinition
	getSessionSettings: () => AgentDefinition['session']
	isSummaryFailedForActiveTurn: () => boolean
	summarize: (prompt: string) => Promise<string>
	waitUntil: (promise: Promise<unknown>) => void
	onCompactionError: (error: unknown) => void
	onHookError: (error: unknown) => void
}) {
	const control = getOrCreateCompactionControl(options.controls, options.session)
	applySessionCompaction({
		session: options.session,
		compaction: effectiveCompaction(options.def.session),
		compact: (messages) => {
			const allowed = control.allowed.values().next().value
			if (allowed === undefined) {
				// Auto-compaction runs inside Session.appendMessage before the reply commit settles. Returning
				// null now and summarizing on waitUntil lets the reply finalize and its done frame go out first.
				scheduleBackgroundCompaction({
					control,
					waitUntil: options.waitUntil,
					onCompactionError: options.onCompactionError,
					onHookError: options.onHookError,
				})
				return Promise.resolve(null)
			}
			control.allowed.delete(allowed)
			// A summary that just failed would stall each later step of the same turn the same way.
			if (options.isSummaryFailedForActiveTurn()) return Promise.resolve(null)
			// Built per compaction, so changed sizes apply to the next one.
			const settings = options.getSessionSettings()
			return createCompactFunction({
				summarize: options.summarize,
				keepRecentTokens: settings.keepRecentTokens,
			})(boundSummaryRound(messages, settings))
		},
		onError: options.onCompactionError,
	})
}
