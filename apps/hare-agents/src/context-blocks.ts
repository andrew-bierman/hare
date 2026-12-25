import type { AgentDefinition } from '@hare/definition'
import type { WritableContextProvider } from 'agents/context'

/**
 * A writable context block that starts from its definition's `initial` text. Think's default provider has no
 * notion of a starting value, so a writable block without this begins empty.
 *
 * `initial` shows only while nothing is stored: `null` means never written, while `''` is a block the model
 * cleared and must stay cleared. It is never stored itself, so threads that haven't written the block pick
 * up a changed `initial` the next time they load.
 */
export function seededBlockProvider(options: {
	store: Pick<WritableContextProvider, 'get' | 'set'>
	initial: string
}): WritableContextProvider {
	const { store, initial } = options
	return {
		get: async () => (await store.get()) ?? initial,
		set: (content) => store.set(content),
	}
}

/** The key Think's default provider stores a session's block under; a seeded block must share it. */
export function contextBlockKey(options: { label: string; sessionId: string }): string {
	return options.sessionId ? `${options.label}_${options.sessionId}` : options.label
}

/** The definition settings behind each of an agent's context blocks, by label; a changed value means a changed block. */
export function contextBlockVersions(
	def: Pick<AgentDefinition, 'memory' | 'blocks'>,
): Map<string, string> {
	return new Map([
		['role', ''],
		...(def.memory.enabled ? [['memory', String(def.memory.maxTokens)] as const] : []),
		...def.blocks.map((block) => [block.label, JSON.stringify(block)] as const),
	])
}
