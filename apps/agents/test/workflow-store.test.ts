import type { WorkflowStep } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { type RunRow, type Sql, type StepRow, WorkflowRunStore } from '../src/workflows/store'

function agentStep(id: string, prompt = 'Go'): WorkflowStep {
	return {
		id,
		type: 'agent',
		prompt,
		retries: 0,
		timeoutMinutes: 5,
		onError: 'fail',
		needs: [],
		join: 'all',
	}
}

function approvalStep(id: string, message = 'Approve?'): WorkflowStep {
	return {
		id,
		type: 'approval',
		message,
		timeoutHours: 24,
		needs: [],
		join: 'all',
	}
}

function createFakeWorkflowSql() {
	const runs = new Map<string, Record<string, string | number | null>>()
	const steps = new Map<string, Record<string, string | number | null>>()
	const createdIndexes: string[] = []
	let rowSeq = 0

	const sql: Sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const q = strings.join('?')
		if (q.includes('CREATE TABLE')) return []
		if (q.includes('CREATE INDEX')) {
			createdIndexes.push(q.replace(/\s+/g, ' ').trim())
			return []
		}

		if (q.includes('INSERT INTO hare_workflow_runs')) {
			const [
				run_id,
				org_id,
				agent_id,
				user_id,
				workflow,
				trigger_kind,
				input,
				idempotency_key,
				created_at,
				checked_at,
			] = values as [
				string,
				string,
				string,
				string,
				string,
				string,
				string,
				string | null,
				number,
				number,
			]
			runs.set(run_id, {
				rowid: ++rowSeq,
				run_id,
				org_id,
				agent_id,
				user_id,
				workflow,
				trigger_kind,
				input,
				idempotency_key,
				status: 'queued',
				error: null,
				created_at,
				ended_at: null,
				checked_at,
			})
			return []
		}

		if (q.includes('INSERT INTO hare_workflow_steps')) {
			const [run_id, step_id, position, type, agent_id] = values as [
				string,
				string,
				number,
				string,
				string | null,
			]
			steps.set(`${run_id}:${step_id}`, {
				run_id,
				step_id,
				position,
				type,
				agent_id,
				status: 'pending',
				text: null,
				output_json: null,
				error: null,
				cost_micro_usd: 0,
				started_at: null,
				ended_at: null,
				event_pending: 0,
			})
			return []
		}

		if (q.includes('FROM hare_workflow_runs WHERE run_id =')) {
			const r = runs.get(values[0] as string)
			return r ? [r] : []
		}

		if (q.includes('FROM hare_workflow_runs WHERE idempotency_key =')) {
			return [...runs.values()].filter((r) => r.idempotency_key === values[0])
		}

		if (q.includes('FROM hare_workflow_runs WHERE ended_at IS NULL')) {
			return [...runs.values()].filter((r) => r.ended_at === null)
		}

		if (q.includes('ended_at IS NOT NULL ORDER BY')) {
			const offset = values[0] as number
			return [...runs.values()]
				.filter((r) => r.ended_at !== null)
				.sort(
					(a, b) =>
						(b.created_at as number) - (a.created_at as number) ||
						(b.rowid as number) - (a.rowid as number),
				)
				.slice(offset)
				.map((r) => ({ run_id: r.run_id }))
		}

		if (q.includes('FROM hare_workflow_runs ORDER BY created_at DESC')) {
			const limit = values[0] as number
			return [...runs.values()]
				.sort(
					(a, b) =>
						(b.created_at as number) - (a.created_at as number) ||
						(b.rowid as number) - (a.rowid as number),
				)
				.slice(0, limit)
		}

		if (q.includes('FROM hare_workflow_steps WHERE run_id =')) {
			const [runId, stepId] = values as [string, string | undefined]
			return [...steps.values()]
				.filter((s) => s.run_id === runId && (!q.includes('AND step_id =') || s.step_id === stepId))
				.sort((a, b) => (a.position as number) - (b.position as number))
				.map((s): StepRow => ({
					stepId: s.step_id as string,
					type: s.type as StepRow['type'],
					agentId: s.agent_id as string | null,
					status: s.status as StepRow['status'],
					text: s.text as string | null,
					outputJson: s.output_json as string | null,
					error: s.error as string | null,
					costMicroUsd: s.cost_micro_usd as number,
					startedAt: s.started_at as number | null,
					endedAt: s.ended_at as number | null,
					eventPending: s.event_pending as number,
				}))
		}

		if (q.includes('LEFT JOIN hare_workflow_steps')) {
			const limit = values[0] as number
			return [...runs.values()]
				.sort(
					(a, b) =>
						(b.created_at as number) - (a.created_at as number) ||
						(b.rowid as number) - (a.rowid as number),
				)
				.slice(0, limit)
				.map((r) => {
					const runSteps = [...steps.values()].filter((s) => s.run_id === r.run_id)
					return {
						runId: r.run_id,
						agentId: r.agent_id,
						workflow: r.workflow,
						trigger: r.trigger_kind,
						status: r.status,
						error: r.error,
						createdAt: r.created_at,
						endedAt: r.ended_at,
						costMicroUsd: runSteps.reduce((sum, s) => sum + (s.cost_micro_usd as number), 0),
						hasWaiting: runSteps.some((s) => s.status === 'waiting') ? 1 : 0,
						hasRunning: runSteps.some((s) => s.status === 'running') ? 1 : 0,
					}
				})
		}

		if (q.includes('UPDATE hare_workflow_steps SET status =') && q.includes("status = 'pending'")) {
			const [status, text, started_at, run_id, step_id] = values as [
				string,
				string | null,
				number,
				string,
				string,
			]
			const s = steps.get(`${run_id}:${step_id}`)
			if (s && s.status === 'pending') {
				s.status = status
				s.text = text
				s.started_at = started_at
			}
			return []
		}

		if (q.includes("UPDATE hare_workflow_runs SET status = 'running'")) {
			const [checked_at, run_id] = values as [number, string]
			const r = runs.get(run_id)
			if (r && r.ended_at === null) {
				r.status = 'running'
				r.checked_at = checked_at
			}
			return []
		}

		if (q.includes('UPDATE hare_workflow_steps SET status =') && q.includes('RETURNING step_id')) {
			const [status, text, output_json, error, cost, ended_at, event_pending, run_id, step_id] =
				values as [
					string,
					string | null,
					string | null,
					string | null,
					number,
					number,
					number,
					string,
					string,
				]
			const r = runs.get(run_id)
			const s = steps.get(`${run_id}:${step_id}`)
			if (!r || r.ended_at !== null || !s || s.ended_at !== null) return []
			s.status = status
			s.text = text
			s.output_json = output_json
			s.error = error
			s.cost_micro_usd = Math.max(s.cost_micro_usd as number, cost)
			s.ended_at = ended_at
			s.event_pending = event_pending
			return [{ step_id }]
		}

		if (q.includes('SET cost_micro_usd = MAX')) {
			const [cost, run_id, step_id] = values as [number, string, string]
			const s = steps.get(`${run_id}:${step_id}`)
			if (s) s.cost_micro_usd = Math.max(s.cost_micro_usd as number, cost)
			return []
		}

		if (q.includes('SET event_pending = 0') && q.includes('step_id =')) {
			const [run_id, step_id] = values as [string, string]
			const s = steps.get(`${run_id}:${step_id}`)
			if (s) s.event_pending = 0
			return []
		}

		if (q.includes('UPDATE hare_workflow_runs SET status =') && q.includes('RETURNING run_id')) {
			const [status, error, ended_at, releaseFlag, run_id] = values as [
				string,
				string | null,
				number,
				number,
				string,
			]
			const r = runs.get(run_id)
			if (!r || r.ended_at !== null) return []
			r.status = status
			r.error = error
			r.ended_at = ended_at
			if (releaseFlag === 1) r.idempotency_key = null
			return [{ run_id }]
		}

		if (q.includes("UPDATE hare_workflow_steps SET status = 'cancelled'")) {
			const [ended_at, run_id] = values as [number, string]
			for (const s of steps.values()) {
				if (s.run_id === run_id && s.ended_at === null) {
					s.status = 'cancelled'
					s.ended_at = ended_at
					s.event_pending = 0
				}
			}
			return []
		}

		if (q.includes('DELETE FROM hare_workflow_steps WHERE run_id IN')) {
			const offset = values[0] as number
			const oldIds = new Set(
				[...runs.values()]
					.filter((r) => r.ended_at !== null)
					.sort(
						(a, b) =>
							(b.created_at as number) - (a.created_at as number) ||
							(b.rowid as number) - (a.rowid as number),
					)
					.slice(offset)
					.map((r) => r.run_id as string),
			)
			for (const [k, s] of steps.entries()) {
				if (oldIds.has(s.run_id as string)) steps.delete(k)
			}
			return []
		}

		if (q.includes('DELETE FROM hare_workflow_runs WHERE run_id IN')) {
			const offset = values[0] as number
			const oldIds = [...runs.values()]
				.filter((r) => r.ended_at !== null)
				.sort(
					(a, b) =>
						(b.created_at as number) - (a.created_at as number) ||
						(b.rowid as number) - (a.rowid as number),
				)
				.slice(offset)
				.map((r) => r.run_id as string)
			for (const id of oldIds) runs.delete(id)
			return []
		}

		if (q.includes('DELETE FROM hare_workflow_steps WHERE run_id =')) {
			const run_id = values[0] as string
			for (const [k, s] of steps.entries()) {
				if (s.run_id === run_id) steps.delete(k)
			}
			return []
		}

		if (q.includes('DELETE FROM hare_workflow_runs WHERE run_id =')) {
			runs.delete(values[0] as string)
			return []
		}

		return []
	}) as Sql

	return { store: new WorkflowRunStore(sql), createdIndexes }
}

describe('WorkflowRunStore', () => {
	it('tracks lifecycle from queued -> waiting -> completed and enforces monotonic transitions', () => {
		const { store } = createFakeWorkflowSql()
		const owner = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }
		store.insert({
			runId: 'run_1',
			owner,
			workflow: 'triage',
			trigger: 'api',
			input: 'hello',
			idempotencyKey: 'idem_1',
			steps: [agentStep('s1'), approvalStep('s2')],
		})

		const inserted = store.run('run_1') as RunRow
		expect(inserted.status).toBe('queued')
		expect(store.runByKey('idem_1')?.runId).toBe('run_1')

		store.begin({ runId: 'run_1', stepId: 's2', status: 'waiting', text: 'Need approval' })
		expect(store.summary(store.run('run_1') as RunRow).status).toBe('waiting')

		expect(
			store.endStep({
				runId: 'run_1',
				stepId: 's1',
				end: { status: 'completed', outputJson: '{"ok":true}', costMicroUsd: 50 },
			}),
		).toBe(true)
		expect(
			store.endStep({
				runId: 'run_1',
				stepId: 's1',
				end: { status: 'failed', error: 'late error', costMicroUsd: 10 },
			}),
		).toBe(false)
		store.raiseStepCost({ runId: 'run_1', stepId: 's1', costMicroUsd: 120 })
		expect(store.step('run_1', 's1')?.costMicroUsd).toBe(120)

		expect(store.endRun({ runId: 'run_1', status: 'completed' })).toBe(true)
		expect(store.endRun({ runId: 'run_1', status: 'failed' })).toBe(false)
		expect(store.step('run_1', 's2')?.status).toBe('cancelled')
		expect(store.summary(store.run('run_1') as RunRow).costMicroUsd).toBe(120)
	})

	it('releases idempotency key when requested and safely parses malformed step outputJson in view()', () => {
		const { store } = createFakeWorkflowSql()
		const owner = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }
		store.insert({
			runId: 'run_bad_json',
			owner,
			workflow: 'triage',
			trigger: 'api',
			input: 'hi',
			idempotencyKey: 'idem_release',
			steps: [agentStep('s1')],
		})

		store.endStep({
			runId: 'run_bad_json',
			stepId: 's1',
			end: { status: 'completed', outputJson: '{not-valid-json' },
		})
		const view = store.view(store.run('run_bad_json') as RunRow)
		expect(view.steps[0]?.output).toBeNull()

		expect(store.endRun({ runId: 'run_bad_json', status: 'failed', releaseKey: true })).toBe(true)
		expect(store.runByKey('idem_release')).toBeUndefined()
	})

	it('prunes finished runs past 100 while keeping active runs', () => {
		const { store } = createFakeWorkflowSql()
		const owner = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }
		for (let i = 0; i < 103; i++) {
			const runId = `run_${i}`
			store.insert({
				runId,
				owner,
				workflow: 'triage',
				trigger: 'api',
				input: 'x',
				idempotencyKey: null,
				steps: [agentStep('s1')],
			})
			if (i < 102) store.endRun({ runId, status: 'completed' })
		}
		const pruned = store.prune()
		expect(pruned).toHaveLength(2)
		expect(store.active().map((r) => r.runId)).toEqual(['run_102'])
	})

	it('recentSummaries returns aggregated cost and waiting status in one query and step() filters by stepId', () => {
		const { store, createdIndexes } = createFakeWorkflowSql()
		const owner = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }
		store.insert({
			runId: 'run_wait',
			owner,
			workflow: 'triage',
			trigger: 'api',
			input: 'x',
			idempotencyKey: null,
			steps: [agentStep('s1'), approvalStep('s2')],
		})
		store.begin({ runId: 'run_wait', stepId: 's1', status: 'running', text: null })
		store.endStep({
			runId: 'run_wait',
			stepId: 's1',
			end: { status: 'completed', costMicroUsd: 250 },
		})
		store.begin({ runId: 'run_wait', stepId: 's2', status: 'waiting', text: 'Need approval' })

		expect(store.step('run_wait', 's2')?.status).toBe('waiting')
		expect(store.step('run_wait', 'missing')).toBeUndefined()
		expect(store.recentSummaries(10)).toEqual([
			expect.objectContaining({
				runId: 'run_wait',
				status: 'waiting',
				costMicroUsd: 250,
			}),
		])
		expect(createdIndexes).toEqual([
			expect.stringContaining('hare_workflow_runs_active_idx'),
			expect.stringContaining('hare_workflow_runs_created_idx'),
			expect.stringContaining('hare_workflow_runs_ended_idx'),
		])
	})
})
