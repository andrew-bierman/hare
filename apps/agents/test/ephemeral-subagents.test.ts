// Subagents that are copies of the agent itself: started on demand with no other agent in the org, and
// never able to do more than the agent that started them.
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import {
	ask,
	CATALOG,
	chargesOf,
	connect,
	definition,
	done,
	type Frame,
	seedAgent,
	sendChat,
	taskResult,
} from './helpers'
import { TOOL_CALL_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const delegate = (tasks: string[]) => `${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ tasks })}`

interface StartedRun {
	kind: string
	runId: string
	display?: { name?: string }
	inputPreview?: unknown
}

/** The runs a turn's delegation started, and the card name of each. */
function startedRuns(frames: Frame[]) {
	return frames
		.filter((f) => f.type === 'agent-tool-event')
		.map(
			(f) => (f as { event: { kind: string; runId: string; display?: { name?: string } } }).event,
		)
		.filter((event) => event.kind === 'started')
}

/** Sends one message, waits for every run it started, and returns what each copy's model was offered. */
async function spawnAndWait(agentId: string, tasks: string[]) {
	const { ws, frames } = await connect(agentId)
	await done(frames, sendChat(ws, delegate(tasks)).request)
	const runs = startedRuns(frames)
	const results = await Promise.all(runs.map((run) => taskResult(ws, run.runId)))
	ws.close()
	const parent = await agent(agentId)
	const turns = await Promise.all(runs.map((run) => parent.lastTurnToolsOfForTest(run.runId)))
	return { runs, results, turns }
}

describe('subagents copied from the agent', () => {
	it('runs several in parallel with no other agent, each with its own task and card', async () => {
		const id = await seedAgent(definition({ instructions: 'Answer like a pirate.' }))
		const { runs, turns } = await spawnAndWait(id, ['count the ships', 'name the crew'])

		expect(runs.map((run) => run.display?.name).sort()).toEqual([
			'count the ships',
			'name the crew',
		])
		for (const turn of turns) {
			expect(turn?.system).toContain('Answer like a pirate.')
			expect(turn?.system).toContain('You are now a subagent')
			// One level by default, and nothing to read in a thread that has only the task.
			expect(turn?.tools).not.toContain('delegate')
			expect(turn?.tools).not.toContain('search_history')
		}
		const charges = await chargesOf(id)
		expect(charges.filter((charge) => charge.parentAgentId === id).length).toBeGreaterThanOrEqual(2)
		expect(charges.every((charge) => charge.userId === 'user-1')).toBe(true)
	})

	it('shows a client the task of a run, never whose it is', async () => {
		const id = await seedAgent(definition())
		const live = await connect(id)
		await done(live.frames, sendChat(live.ws, delegate(['count the ships'])).request)
		await taskResult(live.ws, startedRuns(live.frames)[0]!.runId)
		live.ws.close()
		// A later socket is sent the run again, from storage.
		const replayed = await connect(id)
		await vi.waitFor(() => expect(startedRuns(replayed.frames)).not.toEqual([]))
		replayed.ws.close()

		for (const frames of [live.frames, replayed.frames]) {
			const events = frames.filter((f) => f.type === 'agent-tool-event')
			expect(startedRuns(events).map((run) => run.inputPreview)).toEqual(['count the ships'])
			const sent = JSON.stringify(events)
			for (const secret of [id, 'user-1', 'org-1', '__hareSubAgent', 'parentAgentId'])
				expect(sent).not.toContain(secret)
		}
	})

	it('answers inside the turn for an API run', async () => {
		const id = await seedAgent(definition())
		const result = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			prompt: delegate(['say hello']),
		})
		expect(JSON.stringify(result)).not.toContain('"status":"running"')
		expect((await chargesOf(id)).some((charge) => charge.parentAgentId === id)).toBe(true)
	})

	it('runs on the subagent model when one is set', async () => {
		const model = CATALOG[0]!.id
		const id = await seedAgent(definition({ subAgents: { ephemeral: { model } } }))
		await spawnAndWait(id, ['say hello'])
		const charges = await chargesOf(id)
		expect(charges.find((charge) => charge.parentAgentId === id)?.model).toBe(model)
		expect(charges.find((charge) => charge.parentAgentId === null)?.model).not.toBe(model)
	})

	it('offers no delegation when turned off and there is no one else to hand work to', async () => {
		const id = await seedAgent(definition({ subAgents: { ephemeral: { enabled: false } } }))
		await ask(id, 'hello')
		const turn = await (await agent(id)).lastTurnToolsOfForTest(connectInstanceName(id, 'user-1'))
		expect(turn?.tools).not.toContain('delegate')
		expect(turn?.tools).not.toContain('stop_task')
	})

	/** How many subagent turns were billed, at any depth. */
	const subagentTurns = async (id: string) =>
		new Set(
			(await chargesOf(id))
				.filter((charge) => charge.parentAgentId === id)
				.map((charge) => charge.turnId),
		).size

	it('lets a copy start its own only as deep as the setting says', async () => {
		const id = await seedAgent(definition({ subAgents: { ephemeral: { maxDepth: 2 } } }))
		const { turns } = await spawnAndWait(id, [delegate(['say hello'])])

		expect(turns[0]?.tools).toContain('delegate')
		expect(turns[0]?.tools).not.toContain('stop_task')
		// The copy and the copy's copy.
		expect(await subagentTurns(id)).toBe(2)
	})

	it('takes a copy of a copy out of the same per-request limit', async () => {
		const id = await seedAgent(
			definition({ subAgents: { threadMaxSpawns: 1, ephemeral: { maxDepth: 2 } } }),
		)
		const { turns } = await spawnAndWait(id, [delegate(['say hello'])])

		expect(turns[0]?.tools).toContain('delegate')
		expect(await subagentTurns(id)).toBe(1)
	})
})
