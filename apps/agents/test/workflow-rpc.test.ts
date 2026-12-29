import { connectInstanceName } from '@hare/data/connect'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { workflowRpc } from '../src/workflows/rpc'

const { createDbMock, loadAgentTurnMock } = vi.hoisted(() => ({
	createDbMock: vi.fn(() => ({})),
	loadAgentTurnMock: vi.fn(),
}))

vi.mock('@hare/data', () => ({
	createDb: createDbMock,
	loadAgentTurn: loadAgentTurnMock,
}))

function makeEnv() {
	const member = {
		startWorkflowRun: vi.fn().mockResolvedValue({ ok: true, run: { id: 'run_1' } }),
		getWorkflowRun: vi.fn().mockResolvedValue({ ok: true, run: { id: 'run_1' } }),
		listWorkflowRuns: vi.fn().mockResolvedValue({ ok: true, runs: [] }),
		cancelWorkflowRun: vi.fn().mockResolvedValue({ ok: true, run: { id: 'run_1' } }),
		decideWorkflowApproval: vi.fn().mockResolvedValue({ ok: true, run: { id: 'run_1' } }),
	}
	const idFromName = vi.fn((name: string) => ({ name }))
	const get = vi.fn(() => member)
	const env = {
		DB: {},
		HareChat: { idFromName, get },
	} as unknown as Env
	return { env, member, idFromName, get }
}

const VALID_OWNER = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }

const VALID_AGENT = {
	id: 'agent_1',
	organizationId: 'org_1',
	blocked: null,
	versionId: 'ver_1',
	versionNumber: 1,
	definition: {
		name: 'Test agent',
		instructions: 'Be brief.',
		model: { id: '@cf/test/plain', fallbackId: '@cf/test/fallback' },
		workflows: [
			{
				name: 'triage',
				trigger: 'manual',
				steps: [{ id: 's1', type: 'agent', prompt: 'Summarize' }],
			},
		],
	},
}

describe('workflowRpc', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('rejects malformed payloads with BAD_REQUEST without hitting DB or DO', async () => {
		const { env, idFromName } = makeEnv()
		const rpc = workflowRpc(env)

		const res = await rpc.startWorkflowRun({
			orgId: '',
			agentId: 'agent_1',
			userId: 'user_1',
			workflow: 'triage',
			input: '',
		})
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.status).toBe('BAD_REQUEST')
		expect(loadAgentTurnMock).not.toHaveBeenCalled()
		expect(idFromName).not.toHaveBeenCalled()
	})

	it('refuses unknown or cross-organization agents with NOT_FOUND before touching DO', async () => {
		const { env, idFromName } = makeEnv()
		const rpc = workflowRpc(env)

		loadAgentTurnMock.mockResolvedValueOnce(null)
		expect(await rpc.getWorkflowRun({ ...VALID_OWNER, runId: 'run_1' })).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})

		loadAgentTurnMock.mockResolvedValueOnce({ ...VALID_AGENT, organizationId: 'org_other' })
		expect(await rpc.listWorkflowRuns({ ...VALID_OWNER, limit: 10 })).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})
		expect(idFromName).not.toHaveBeenCalled()
	})

	it('guards blocked agents, unsaved versions, and missing workflows on startWorkflowRun', async () => {
		const { env, member } = makeEnv()
		const rpc = workflowRpc(env)

		loadAgentTurnMock.mockResolvedValueOnce({
			...VALID_AGENT,
			blocked: { code: 'agent_suspended', message: 'This agent is paused.' },
		})
		expect(await rpc.startWorkflowRun({ ...VALID_OWNER, workflow: 'triage', input: 'hi' })).toEqual(
			{
				ok: false,
				status: 'FORBIDDEN',
				message: 'This agent is paused.',
			},
		)

		loadAgentTurnMock.mockResolvedValueOnce({
			...VALID_AGENT,
			versionId: null,
			versionNumber: null,
		})
		expect(await rpc.startWorkflowRun({ ...VALID_OWNER, workflow: 'triage', input: 'hi' })).toEqual(
			{
				ok: false,
				status: 'BAD_REQUEST',
				message: 'This agent has no saved version.',
			},
		)

		loadAgentTurnMock.mockResolvedValueOnce(VALID_AGENT)
		expect(
			await rpc.startWorkflowRun({ ...VALID_OWNER, workflow: 'missing', input: 'hi' }),
		).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Workflow not found.',
		})
		expect(member.startWorkflowRun).not.toHaveBeenCalled()
	})

	it('routes valid start, get, list, cancel, and approval calls to the caller member DO', async () => {
		const { env, member, idFromName } = makeEnv()
		const rpc = workflowRpc(env)
		loadAgentTurnMock.mockResolvedValue(VALID_AGENT)

		await rpc.startWorkflowRun({
			...VALID_OWNER,
			workflow: 'triage',
			input: 'hello',
			idempotencyKey: 'key_1',
		})
		expect(idFromName).toHaveBeenCalledWith(connectInstanceName('agent_1', 'user_1'))
		expect(member.startWorkflowRun).toHaveBeenCalledWith({
			owner: VALID_OWNER,
			definition: expect.objectContaining({ name: 'triage' }),
			trigger: 'api',
			input: 'hello',
			idempotencyKey: 'key_1',
		})

		await rpc.getWorkflowRun({ ...VALID_OWNER, runId: 'run_1' })
		expect(member.getWorkflowRun).toHaveBeenCalledWith('run_1')

		await rpc.listWorkflowRuns({ ...VALID_OWNER, limit: 25 })
		expect(member.listWorkflowRuns).toHaveBeenCalledWith(25)

		await rpc.cancelWorkflowRun({ ...VALID_OWNER, runId: 'run_1' })
		expect(member.cancelWorkflowRun).toHaveBeenCalledWith('run_1')

		await rpc.decideWorkflowApproval({
			...VALID_OWNER,
			runId: 'run_1',
			stepId: 'step_1',
			approved: true,
		})
		expect(member.decideWorkflowApproval).toHaveBeenLastCalledWith({
			runId: 'run_1',
			stepId: 'step_1',
			approved: true,
		})

		await rpc.decideWorkflowApproval({
			...VALID_OWNER,
			runId: 'run_1',
			stepId: 'step_1',
			approved: false,
			reason: 'Rejected',
		})
		expect(member.decideWorkflowApproval).toHaveBeenLastCalledWith({
			runId: 'run_1',
			stepId: 'step_1',
			approved: false,
			reason: 'Rejected',
		})
	})
})
