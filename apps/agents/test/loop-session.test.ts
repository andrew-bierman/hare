// Loop and session settings as Think and the provider receive them, not as the definition stores them.
import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ask, connect, definition, done, seedAgent, seedOrg, sendChat } from './helpers'
import { PRIMARY_DOWN, TOOL_CALL_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

beforeAll(async () => {
	await seedOrg()
})

const notesBlock = (overrides: Record<string, unknown> = {}) => ({
	label: 'notes',
	description: 'Running notes',
	maxTokens: 1_000,
	writable: true,
	initial: 'Start from the checklist.',
	...overrides,
})

const setContext = (input: Record<string, string>) =>
	`${TOOL_CALL_PREFIX}set_context:${JSON.stringify(input)}`

describe('writable context blocks', () => {
	it('should start from their initial content and stay writable', async () => {
		const agentId = await seedAgent(definition({ blocks: [notesBlock()] }))
		await ask(agentId, 'hello')
		const stub = await agent(agentId)
		const seen = await stub.lastTurnToolsForTest()
		expect(seen.system).toContain('Start from the checklist.')
		expect(seen.tools).toContain('set_context')
		expect(await stub.contextBlockForTest('notes')).toEqual({
			content: 'Start from the checklist.',
			writable: true,
		})
	})

	it('should keep a model edit instead of returning to the initial content', async () => {
		const agentId = await seedAgent(definition({ blocks: [notesBlock()] }))
		await ask(agentId, setContext({ label: 'notes', content: 'Edited by the model.' }))
		const stub = await agent(agentId)
		expect((await stub.contextBlockForTest('notes'))?.content).toBe('Edited by the model.')
	})

	it('should append to the initial content rather than replace it', async () => {
		const agentId = await seedAgent(definition({ blocks: [notesBlock()] }))
		await ask(agentId, setContext({ label: 'notes', content: ' Then review.', action: 'append' }))
		const content = (await (await agent(agentId)).contextBlockForTest('notes'))?.content
		expect(content).toContain('Start from the checklist.')
		expect(content).toContain('Then review.')
	})

	it('should store under the same key scheme as blocks on the default provider', async () => {
		// `plain` has no initial text, so Think's own provider stores it. If an SDK upgrade moves that table or
		// key, the seeded block would stop finding content written before the upgrade; this catches it.
		const agentId = await seedAgent(
			definition({ blocks: [notesBlock(), notesBlock({ label: 'plain', initial: '' })] }),
		)
		await ask(agentId, setContext({ label: 'notes', content: 'a' }))
		await ask(agentId, setContext({ label: 'plain', content: 'b' }))
		const rows = await (await agent(agentId)).contextBlockRowsForTest()
		const notes = rows.find((row) => row.content === 'a')
		const plain = rows.find((row) => row.content === 'b')
		expect(notes?.label.startsWith('notes')).toBe(true)
		expect(plain?.label.startsWith('plain')).toBe(true)
		expect(notes?.label.slice('notes'.length)).toBe(plain?.label.slice('plain'.length))
	})
})

describe('loop settings', () => {
	it('should hand Think the stored loop values', async () => {
		const agentId = await seedAgent(
			definition({
				loop: { maxSteps: 7, stallTimeoutMs: 45_000, messageConcurrency: 'debounce' },
			}),
		)
		await ask(agentId, 'hello')
		expect(await (await agent(agentId)).loopSettingsForTest()).toMatchObject({
			maxSteps: 7,
			stallTimeoutMs: 45_000,
			recoveryNoProgressTimeoutMs: 45_000,
			messageConcurrency: { strategy: 'debounce' },
		})
	})
})

describe('overflow guard', () => {
	it('should fire at the configured tokens, not at a fraction of them', async () => {
		const agentId = await seedAgent(definition({ session: { overflowGuardTokens: 50_000 } }))
		await ask(agentId, 'hello')
		expect((await (await agent(agentId)).loopSettingsForTest()).contextOverflow).toEqual({
			reactive: true,
			proactive: { maxInputTokens: 50_000, headroom: 1 },
		})
	})

	it('should keep only the reactive layer when set to 0', async () => {
		const agentId = await seedAgent(definition({ session: { overflowGuardTokens: 0 } }))
		await ask(agentId, 'hello')
		expect((await (await agent(agentId)).loopSettingsForTest()).contextOverflow).toEqual({
			reactive: true,
		})
	})

	it('should leave both layers unset when compaction is off', async () => {
		const agentId = await seedAgent(
			definition({ session: { compaction: { enabled: false }, overflowGuardTokens: 50_000 } }),
		)
		await ask(agentId, 'hello')
		expect((await (await agent(agentId)).loopSettingsForTest()).contextOverflow).toBeNull()
	})
})

describe('sampling', () => {
	const sampling = {
		temperature: 0.2,
		topP: 0.9,
		maxOutputTokens: 64,
		stopSequences: ['END'],
	}

	it('should reach the provider on the primary and the fallback leg', async () => {
		const agentId = await seedAgent(definition({ model: { sampling } }))
		await ask(agentId, PRIMARY_DOWN)
		const calls = (await (await agent(agentId)).samplingCallsForTest()).filter(
			(call) => call.call === 'stream',
		)
		expect(calls).toEqual([
			{ modelId: '@cf/test/plain', call: 'stream', sampling },
			{ modelId: '@cf/test/fallback', call: 'stream', sampling },
		])
	})

	it('should not shape compaction summaries', async () => {
		const agentId = await seedAgent(
			definition({
				model: { sampling },
				session: { compactAfterTokens: 4_000, keepRecentTokens: 1_000 },
			}),
		)
		const { ws, frames } = await connect(agentId)
		const stub = await agent(agentId)
		for (const n of [1, 2, 3])
			await done(frames, sendChat(ws, `${n} ${'filler '.repeat(800)}`).request)
		await vi.waitFor(async () => {
			const summaries = (await stub.samplingCallsForTest()).filter(
				(call) => call.call === 'generate',
			)
			expect(summaries.length).toBeGreaterThan(0)
			// Only the summary's own output cap is set, not the agent's 64 tokens or its stop sequence.
			for (const summary of summaries) expect(summary.sampling).toEqual({ maxOutputTokens: 6_000 })
		})
		ws.close()
	})
})
