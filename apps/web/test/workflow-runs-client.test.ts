import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'
import { createRecordingApiClient, type RecordingApiClient } from './recording-api'

const apiState = vi.hoisted(() => ({
	client: null as RecordingApiClient | null,
}))

vi.mock('../src/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return { ...actual, apiClient: () => Promise.resolve({ v1: apiState.client!.v1 }) }
})

import {
	answerApproval,
	cancelWorkflowRun,
	isAwaitingApproval,
	messageOf,
	RUN_STATUS_LABEL,
	startWorkflowRun,
	stepStatusLabel,
	TRIGGER_LABEL,
	workflowRunQuery,
	workflowRunsKey,
	workflowRunsQuery,
} from '../src/lib/workflow-runs'

const ref = { orgId: 'org-1', agentId: 'agent-1' }
const runsPath = [
	'v1',
	'orgs',
	{ orgId: 'org-1' },
	'agents',
	{ agentId: 'agent-1' },
	'workflow-runs',
]

let client: RecordingApiClient

beforeEach(() => {
	client = createRecordingApiClient()
	apiState.client = client
})

type QueryFn = (context: unknown) => Promise<unknown>
async function runQuery(options: { queryFn?: unknown }) {
	const fn = options.queryFn
	if (typeof fn !== 'function') throw new Error('Missing queryFn')
	return (fn as QueryFn)({})
}

type IntervalFn = (query: { state: { data?: unknown } }) => number | false
function intervalOf(options: { refetchInterval?: unknown }) {
	const interval = options.refetchInterval
	if (typeof interval !== 'function') throw new Error('Missing refetchInterval')
	return interval as IntervalFn
}

function step(type: 'agent' | 'approval' | 'sleep', status: string) {
	return { type, status } as Parameters<typeof stepStatusLabel>[0]
}

describe('workflow run queries', () => {
	it('uses stable keys for a run list and single run', () => {
		expect(workflowRunsKey(ref)).toEqual(['agents', 'org-1', 'agent-1', 'workflow-runs'])
		expect(workflowRunsQuery(ref).queryKey).toEqual([
			'agents',
			'org-1',
			'agent-1',
			'workflow-runs',
			'list',
		])
		const single = workflowRunQuery({ ...ref, runId: 'run-1' })
		expect(single.queryKey).toEqual(['agents', 'org-1', 'agent-1', 'workflow-runs', 'run-1'])
		expect(single.retry).toBe(false)
	})

	it('polls only while a listed or single run can still change', () => {
		const listInterval = intervalOf(workflowRunsQuery(ref))
		expect(listInterval({ state: { data: { runs: [{ status: 'running' }] } } })).toBe(2_000)
		expect(listInterval({ state: { data: { runs: [{ status: 'waiting' }] } } })).toBe(2_000)
		expect(listInterval({ state: { data: { runs: [{ status: 'completed' }] } } })).toBe(false)
		expect(listInterval({ state: { data: { runs: [] } } })).toBe(false)
		expect(listInterval({ state: {} })).toBe(false)

		const runInterval = intervalOf(workflowRunQuery({ ...ref, runId: 'run-1' }))
		expect(runInterval({ state: { data: { status: 'queued' } } })).toBe(2_000)
		expect(runInterval({ state: { data: { status: 'failed' } } })).toBe(false)
		expect(runInterval({ state: {} })).toBe(false)
	})

	it('fetches the list and a single run through their Eden paths', async () => {
		const listed = { runs: [{ runId: 'run-1', status: 'running' }] }
		client.respond(() => ({ data: listed, error: null, status: 200 }))
		expect(await runQuery(workflowRunsQuery(ref))).toEqual(listed)
		expect(client.calls.at(-1)).toEqual({
			path: runsPath,
			method: 'get',
			arg: { query: { limit: 20 } },
		})

		const run = { runId: 'run-1', status: 'running', steps: [] }
		client.respond(() => ({ data: run, error: null, status: 200 }))
		expect(await runQuery(workflowRunQuery({ ...ref, runId: 'run-1' }))).toEqual(run)
		expect(client.calls.at(-1)).toEqual({
			path: [...runsPath, { runId: 'run-1' }],
			method: 'get',
			arg: undefined,
		})
	})

	it('surfaces a server message and falls back when the error has none', async () => {
		client.respond(() => ({ data: null, error: { value: { message: 'Run is gone.' } } }))
		await expect(
			startWorkflowRun({ ...ref, workflow: 'digest', input: 'hi', idempotencyKey: 'k' }),
		).rejects.toThrow('Run is gone.')

		client.respond(() => ({ data: null, error: {} }))
		await expect(cancelWorkflowRun({ ...ref, runId: 'run-1' })).rejects.toThrow('Request failed.')
	})
})

describe('workflow run requests', () => {
	it('starts, cancels, and answers an approval with trimmed optional reason', async () => {
		client.respond(() => ({ data: { runId: 'run-1' }, error: null, status: 200 }))

		await startWorkflowRun({
			...ref,
			workflow: 'digest',
			input: 'today',
			idempotencyKey: 'key-1',
		})
		expect(client.calls.at(-1)).toEqual({
			path: runsPath,
			method: 'post',
			arg: { workflow: 'digest', input: 'today', idempotencyKey: 'key-1' },
		})

		await cancelWorkflowRun({ ...ref, runId: 'run-1' })
		expect(client.calls.at(-1)).toEqual({
			path: [...runsPath, { runId: 'run-1' }, 'cancel'],
			method: 'post',
			arg: undefined,
		})

		await answerApproval({
			...ref,
			runId: 'run-1',
			stepId: 'review',
			approved: true,
			reason: '  Looks good  ',
		})
		expect(client.calls.at(-1)).toEqual({
			path: [...runsPath, { runId: 'run-1' }, 'approvals', { stepId: 'review' }],
			method: 'post',
			arg: { approved: true, reason: 'Looks good' },
		})

		await answerApproval({
			...ref,
			runId: 'run-1',
			stepId: 'review',
			approved: false,
			reason: '   ',
		})
		expect(client.calls.at(-1)).toEqual({
			path: [...runsPath, { runId: 'run-1' }, 'approvals', { stepId: 'review' }],
			method: 'post',
			arg: { approved: false },
		})
	})
})

describe('workflow run wording', () => {
	it('labels every run status and trigger', () => {
		expect(RUN_STATUS_LABEL).toEqual({
			queued: 'Starting',
			running: 'Running',
			waiting: 'Waiting',
			completed: 'Completed',
			failed: 'Failed',
			cancelled: 'Cancelled',
		})
		expect(TRIGGER_LABEL).toEqual({
			api: 'Started by you',
			schedule: 'Started by a schedule',
			webhook: 'Started by the webhook',
		})
	})

	it('distinguishes waiting for approval from other waiting steps', () => {
		expect(isAwaitingApproval(step('approval', 'waiting'))).toBe(true)
		expect(isAwaitingApproval(step('agent', 'waiting'))).toBe(false)
		expect(stepStatusLabel(step('approval', 'waiting'))).toBe('Waiting for you')
		expect(stepStatusLabel(step('approval', 'completed'))).toBe('Approved')
		expect(stepStatusLabel(step('approval', 'failed'))).toBe('Failed')
		expect(stepStatusLabel(step('sleep', 'pending'))).toBe('Not started')
		expect(stepStatusLabel(step('agent', 'skipped'))).toBe('Skipped')
		expect(stepStatusLabel(step('agent', 'cancelled'))).toBe('Cancelled')
		expect(stepStatusLabel(step('agent', 'running'))).toBe('Running')
	})

	it('reads messages from errors and falls back otherwise', () => {
		expect(messageOf(new Error('Run failed.'))).toBe('Run failed.')
		expect(messageOf('plain text')).toBe('Something went wrong.')
		expect(messageOf({ message: 'not an Error' })).toBe('Something went wrong.')
		expect(messageOf(null)).toBe('Something went wrong.')
	})
})
