import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentFilesViaBinding } from '../src/lib/files.server'
import { workflowsViaBinding } from '../src/lib/workflows.server'

const binding = env.HARE_AGENTS as unknown as Record<string, unknown>
const saved = new Map<string, unknown>()

function install(name: string, implementation: ReturnType<typeof vi.fn>) {
	if (!saved.has(name)) saved.set(name, binding[name])
	binding[name] = implementation
	return implementation
}

afterEach(() => {
	for (const [name, original] of saved) {
		if (original === undefined) delete binding[name]
		else binding[name] = original
	}
	saved.clear()
	vi.restoreAllMocks()
})

const fileMeta = {
	id: 'file_1',
	filename: 'notes.txt',
	mediaType: 'text/plain',
	size: 3,
	url: 'https://hare.test/api/v1/orgs/org-1/agents/agent-1/files/file_1',
	workspacePath: '/workspace/uploads/file_1/notes.txt',
	createdAt: '2026-01-01T00:00:00.000Z',
}
const uploadInput = {
	orgId: 'org-1',
	agentId: 'agent-1',
	userId: 'user-1',
	filename: 'notes.txt',
	mediaType: 'text/plain',
	bytes: new Uint8Array([1, 2, 3]),
	origin: 'https://hare.test',
}
const scopedInput = { orgId: 'org-1', agentId: 'agent-1', userId: 'user-1' }

describe('agentFilesViaBinding', () => {
	it('returns uploaded metadata and raw bytes from the agents service', async () => {
		const upload = install(
			'uploadAgentFile',
			vi.fn().mockResolvedValue({ ok: true, result: fileMeta }),
		)
		const download = install(
			'downloadAgentFile',
			vi.fn().mockResolvedValue({
				ok: true,
				result: { meta: fileMeta, bytes: new Uint8Array([1, 2, 3]) },
			}),
		)

		await expect(agentFilesViaBinding.upload(uploadInput)).resolves.toEqual(fileMeta)
		expect(upload).toHaveBeenCalledWith(uploadInput)
		await expect(
			agentFilesViaBinding.download({ ...scopedInput, fileId: fileMeta.id }),
		).resolves.toEqual({ meta: fileMeta, bytes: new Uint8Array([1, 2, 3]) })
		expect(download).toHaveBeenCalledWith({ ...scopedInput, fileId: fileMeta.id })
	})

	it('unwraps the file list and delete acknowledgement', async () => {
		install(
			'listAgentFiles',
			vi.fn().mockResolvedValue({ ok: true, result: { files: [fileMeta] } }),
		)
		install(
			'deleteAgentFile',
			vi.fn().mockResolvedValue({ ok: true, result: { deleted: true, id: fileMeta.id } }),
		)

		await expect(
			agentFilesViaBinding.list({ ...scopedInput, origin: 'https://hare.test' }),
		).resolves.toEqual([fileMeta])
		await expect(
			agentFilesViaBinding.delete({ ...scopedInput, fileId: fileMeta.id }),
		).resolves.toEqual({ deleted: true, id: fileMeta.id })
	})

	it('maps every RPC failure to an OperationError with the service status', async () => {
		const failure = {
			ok: false,
			status: 'PAYMENT_REQUIRED',
			message: 'Storage quota exceeded.',
		}
		install('uploadAgentFile', vi.fn().mockResolvedValue(failure))
		install('downloadAgentFile', vi.fn().mockResolvedValue(failure))
		install('listAgentFiles', vi.fn().mockResolvedValue(failure))
		install('deleteAgentFile', vi.fn().mockResolvedValue(failure))

		const calls = [
			() => agentFilesViaBinding.upload(uploadInput),
			() => agentFilesViaBinding.download({ ...scopedInput, fileId: fileMeta.id }),
			() => agentFilesViaBinding.list({ ...scopedInput, origin: 'https://hare.test' }),
			() => agentFilesViaBinding.delete({ ...scopedInput, fileId: fileMeta.id }),
		]
		for (const call of calls) {
			await expect(call()).rejects.toMatchObject({
				name: 'OperationError',
				status: 'PAYMENT_REQUIRED',
				httpStatus: 402,
				message: 'Storage quota exceeded.',
			})
		}
	})
})

const runView = {
	runId: 'run-1',
	agentId: 'agent-1',
	workflow: 'digest',
	trigger: 'webhook',
	status: 'running',
	error: null,
	costMicroUsd: 12,
	createdAt: 1,
	endedAt: null,
	input: 'today',
	steps: [
		{
			id: 'draft',
			type: 'agent',
			status: 'completed',
			text: '{"items":[1]}',
			output: { items: [1] },
			error: null,
			costMicroUsd: 12,
			startedAt: 1,
			endedAt: 2,
		},
	],
}
const runSummary = {
	runId: 'run-1',
	agentId: 'agent-1',
	workflow: 'digest',
	trigger: 'webhook',
	status: 'running',
	error: null,
	costMicroUsd: 12,
	createdAt: 1,
	endedAt: null,
}
const owner = { orgId: 'org-1', agentId: 'agent-1', userId: 'user-1' }

describe('workflowsViaBinding', () => {
	it('parses each successful RPC payload and forwards the input', async () => {
		const start = install(
			'startWorkflowRun',
			vi.fn().mockResolvedValue({ ok: true, resultJson: JSON.stringify(runView) }),
		)
		const list = install(
			'listWorkflowRuns',
			vi.fn().mockResolvedValue({ ok: true, resultJson: JSON.stringify([runSummary]) }),
		)
		const get = install(
			'getWorkflowRun',
			vi.fn().mockResolvedValue({ ok: true, resultJson: JSON.stringify(runView) }),
		)
		const cancel = install(
			'cancelWorkflowRun',
			vi.fn().mockResolvedValue({ ok: true, resultJson: JSON.stringify(runView) }),
		)
		const decide = install(
			'decideWorkflowApproval',
			vi.fn().mockResolvedValue({ ok: true, resultJson: JSON.stringify(runView) }),
		)

		const startInput = { ...owner, workflow: 'digest', input: 'today', idempotencyKey: 'key-1' }
		const listInput = { ...owner, limit: 5 }
		const runInput = { ...owner, runId: 'run-1' }
		const approvalInput = { ...runInput, stepId: 'review', approved: false, reason: 'Not yet' }

		await expect(workflowsViaBinding.start(startInput)).resolves.toEqual(runView)
		expect(start).toHaveBeenCalledWith(startInput)
		await expect(workflowsViaBinding.list(listInput)).resolves.toEqual([runSummary])
		expect(list).toHaveBeenCalledWith(listInput)
		await expect(workflowsViaBinding.get(runInput)).resolves.toEqual(runView)
		expect(get).toHaveBeenCalledWith(runInput)
		await expect(workflowsViaBinding.cancel(runInput)).resolves.toEqual(runView)
		expect(cancel).toHaveBeenCalledWith(runInput)
		await expect(workflowsViaBinding.decideApproval(approvalInput)).resolves.toEqual(runView)
		expect(decide).toHaveBeenCalledWith(approvalInput)
	})

	it('passes service errors through untouched without logging a crash', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
		install(
			'getWorkflowRun',
			vi.fn().mockResolvedValue({ ok: false, status: 'NOT_FOUND', message: 'Run not found.' }),
		)

		await expect(workflowsViaBinding.get({ ...owner, runId: 'missing' })).rejects.toMatchObject({
			name: 'OperationError',
			status: 'NOT_FOUND',
			httpStatus: 404,
			message: 'Run not found.',
		})
		expect(consoleError).not.toHaveBeenCalled()
	})

	it('wraps malformed JSON, schema mismatches, and RPC crashes in a stable error', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
		install('getWorkflowRun', vi.fn().mockResolvedValue({ ok: true, resultJson: '{not json' }))
		await expect(workflowsViaBinding.get({ ...owner, runId: 'run-1' })).rejects.toThrow(
			'The workflow request failed.',
		)
		expect(consoleError).toHaveBeenCalledWith('Workflow request failed', expect.any(SyntaxError))

		install(
			'listWorkflowRuns',
			vi.fn().mockResolvedValue({
				ok: true,
				resultJson: JSON.stringify({ runId: 'not-an-array' }),
			}),
		)
		await expect(workflowsViaBinding.list({ ...owner, limit: 20 })).rejects.toThrow(
			'The workflow request failed.',
		)
		expect(consoleError).toHaveBeenLastCalledWith('Workflow request failed', expect.anything())

		install('cancelWorkflowRun', vi.fn().mockRejectedValue(new Error('RPC unavailable')))
		const failure = await workflowsViaBinding.cancel({ ...owner, runId: 'run-1' }).then(
			() => null,
			(error: unknown) => error,
		)
		expect(failure).toBeInstanceOf(Error)
		expect(failure).toMatchObject({ message: 'The workflow request failed.' })
		expect((failure as Error).cause).toMatchObject({ message: 'RPC unavailable' })
		expect(consoleError).toHaveBeenCalledTimes(3)
	})
})
