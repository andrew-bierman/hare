// The org-wide run mirror (`agent_runs`): what hare-agents writes to D1 as a turn starts, steps and ends.
import { env, exports } from 'cloudflare:workers'
import { createDb, RUN_STALE_MS, startAgentRun, tidyAgentRuns, updateAgentRun } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import { ask, connect, definition, done, seedAgent, sendChat, serveFakes } from './helpers'
import { fakeMcpServer } from './mcp-server'
import { FAIL_WORD, TOOL_CALL_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const db = createDb(env.DB)
const mcp = fakeMcpServer({ origin: 'https://runs-mcp.test', toolName: 'ping' })
serveFakes([mcp])

const runsOf = (agentId: string) =>
	db.query.agentRuns.findMany({ where: (run, { eq }) => eq(run.agentId, agentId) })
const toolsOf = (runId: string) =>
	db.query.agentRunTools.findMany({ where: (row, { eq }) => eq(row.runId, runId) })

/** The agent's only run, once it has ended. */
async function endedRun(agentId: string) {
	return vi.waitFor(
		async () => {
			const [run, ...others] = await runsOf(agentId)
			expect(others).toEqual([])
			expect(run?.endedAt).toBeInstanceOf(Date)
			return run!
		},
		{ timeout: 5000 },
	)
}

const callTool = (name: string, input: unknown) =>
	`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name, input })}`

describe('agent_runs', () => {
	it('records a chat turn with its outcome, model and tokens', async () => {
		const agentId = await seedAgent()
		await ask(agentId, 'hello')
		const run = await endedRun(agentId)
		expect(run).toMatchObject({
			organizationId: 'org-1',
			trigger: 'chat',
			status: 'completed',
			model: '@cf/test/plain',
			toolCalls: 0,
			toolFailures: 0,
		})
		expect(run.inputTokens + run.outputTokens).toBeGreaterThan(0)
		expect(run.endedAt!.getTime()).toBeGreaterThanOrEqual(run.startedAt.getTime())
	})

	it('shows a run as running while it streams', async () => {
		const agentId = await seedAgent()
		const agent = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, 'user-1'),
		)
		await agent.configureStreamHoldForTest()
		const { ws, frames } = await connect(agentId)
		try {
			const { request } = sendChat(ws, 'hello')
			await vi.waitFor(async () =>
				expect(await runsOf(agentId)).toEqual([
					expect.objectContaining({ status: 'running', endedAt: null }),
				]),
			)
			await agent.releaseStreamForTest()
			await done(frames, request)
		} finally {
			await agent.releaseStreamForTest()
			ws.close()
		}
		expect((await endedRun(agentId)).status).toBe('completed')
	})

	it('records a failed turn as an error', async () => {
		const agentId = await seedAgent()
		const { ws, frames } = await connect(agentId)
		await done(frames, sendChat(ws, FAIL_WORD).request)
		ws.close()
		expect((await endedRun(agentId)).status).toBe('error')
	})

	it('counts a tool that throws as a failure', async () => {
		const agentId = await seedAgent()
		await ask(agentId, callTool('no_such_tool', {}))
		const run = await endedRun(agentId)
		expect(run).toMatchObject({ status: 'completed', toolCalls: 1, toolFailures: 1 })
		// A name the model made up is not a tool, so the call stays with the tool that refused it.
		expect(await toolsOf(run.id)).toEqual([
			{ runId: run.id, server: '', tool: 'call_tool', calls: 1, failures: 1 },
		])
	})

	it('counts an MCP tool found by search under its server and own name', async () => {
		const agentId = await seedAgent(
			definition({
				mcp: {
					servers: [{ name: 'runs', url: 'https://runs-mcp.test/mcp', approval: 'always' }],
				},
			}),
		)
		await ask(agentId, callTool('tool_runs_ping', {}))
		const run = await endedRun(agentId)
		expect(await toolsOf(run.id)).toEqual([
			{ runId: run.id, server: 'runs', tool: 'ping', calls: 1, failures: 0 },
		])
	})

	it('tells API runs and webhook events apart from chat', async () => {
		const [api, hooked] = [await seedAgent(), await seedAgent()]
		await exports.default.runAgent({
			orgId: 'org-1',
			agentId: api,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect((await endedRun(api)).trigger).toBe('api')

		const agent = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(hooked, 'user-1'),
		)
		await agent.handleEvent({
			webhookId: 'evt-1',
			timestamp: Math.floor(Date.now() / 1000),
			body: '{}',
			orgId: 'org-1',
		})
		expect((await endedRun(hooked)).trigger).toBe('webhook')
	})

	it('closes a run whose agent went away, but not one that is still stepping', async () => {
		const agentId = await seedAgent()
		const now = Date.now()
		const old = new Date(now - 2 * RUN_STALE_MS)
		const run = { orgId: 'org-1', agentId, trigger: 'chat' as const, model: 'm', at: old }
		const [lost, slow] = [`${agentId}:lost`, `${agentId}:slow`]
		await startAgentRun(db, { ...run, id: lost })
		await startAgentRun(db, { ...run, id: slow })
		await updateAgentRun(db, { id: slow, at: new Date(now), inputTokens: 5 })
		// Past the longest range the dashboard offers.
		await startAgentRun(db, { ...run, id: `${agentId}:old`, at: new Date(now - 93 * 86_400_000) })
		await tidyAgentRuns(db, now)
		const byId = new Map((await runsOf(agentId)).map((r) => [r.id, r]))
		expect(byId.size).toBe(2)
		expect(byId.get(lost)).toMatchObject({ status: 'interrupted', endedAt: old })
		expect(byId.get(slow)).toMatchObject({ status: 'running', endedAt: null, inputTokens: 5 })
	})
})
