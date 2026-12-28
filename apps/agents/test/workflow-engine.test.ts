import type { AgentWorkflowDefinition, WorkflowStep } from '@hare/definition'
import { describe, expect, it, vi } from 'vitest'
import {
	runDag,
	type StepOutcome,
	type StepResult,
	WorkflowStepError,
} from '../src/workflows/engine'

type AgentStep = Extract<WorkflowStep, { type: 'agent' }>

function agent(id: string, overrides: Partial<AgentStep> = {}): AgentStep {
	return {
		id,
		type: 'agent',
		needs: [],
		join: 'all',
		prompt: id,
		retries: 0,
		timeoutMinutes: 1,
		onError: 'fail',
		...overrides,
	}
}

function workflow(steps: WorkflowStep[], maxConcurrency = 5): AgentWorkflowDefinition {
	return { name: 'test', description: '', maxConcurrency, triggers: { webhook: false }, steps }
}

function reply(text: string, output: unknown = null): StepResult {
	return { text, output, costMicroUsd: 1 }
}

function statuses(outcomes: Record<string, StepOutcome>) {
	return Object.fromEntries(Object.entries(outcomes).map(([id, { status }]) => [id, status]))
}

/** Lets every already-resolved promise chain run on. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

interface Deferred {
	resolve: (result: StepResult) => void
	reject: (error: unknown) => void
}

/** Runs a workflow whose steps finish only when the test says so. */
function controlled(definition: AgentWorkflowDefinition) {
	const pending = new Map<string, Deferred>()
	const started: string[] = []
	const prompts: Record<string, string> = {}
	let done = false
	const result = runDag({
		workflow: definition,
		input: 'in',
		executeStep: (step, text) => {
			started.push(step.id)
			prompts[step.id] = text
			return new Promise((resolve, reject) => pending.set(step.id, { resolve, reject }))
		},
	}).finally(() => {
		done = true
	})
	const take = (id: string) => {
		const deferred = pending.get(id)
		if (!deferred) throw new Error(`${id} is not running`)
		pending.delete(id)
		return deferred
	}
	return {
		result,
		started,
		prompts,
		running: () => [...pending.keys()],
		isDone: () => done,
		finish: async (id: string, value = reply(id)) => {
			take(id).resolve(value)
			await flush()
		},
		fail: async (id: string, error: unknown) => {
			take(id).reject(error)
			await flush()
		},
	}
}

describe('runDag ordering', () => {
	it('should run a chain in order and pass results along', async () => {
		const prompts: string[] = []
		const result = await runDag({
			workflow: workflow([
				agent('c', { needs: ['b'], prompt: '{{steps.a.text}}+{{steps.b.output.n}}' }),
				agent('b', { needs: ['a'], prompt: 'b:{{steps.a.text}}' }),
				agent('a', { prompt: 'a:{{input}}' }),
			]),
			input: 'go',
			executeStep: async (step, text) => {
				prompts.push(text)
				return reply(`<${step.id}>`, { n: 7 })
			},
		})
		expect(prompts).toEqual(['a:go', 'b:<a>', '<a>+7'])
		expect(result.status).toBe('completed')
		expect(Object.keys(result.outcomes)).toEqual(['c', 'b', 'a'])
		expect(result.outcomes.a).toEqual({ status: 'completed', result: reply('<a>', { n: 7 }) })
	})

	it('should fan out in parallel and fan in once all needs settle', async () => {
		const run = controlled(
			workflow([
				agent('root'),
				agent('x', { needs: ['root'] }),
				agent('y', { needs: ['root'] }),
				agent('end', { needs: ['x', 'y'], prompt: '{{steps.x.text}}{{steps.y.text}}' }),
			]),
		)
		expect(run.running()).toEqual(['root'])
		await run.finish('root')
		expect(run.running()).toEqual(['x', 'y'])
		await run.finish('y')
		expect(run.running()).toEqual(['x'])
		await run.finish('x')
		expect(run.prompts.end).toBe('xy')
		await run.finish('end')
		expect((await run.result).status).toBe('completed')
	})

	it('should start a dependent without waiting for unrelated steps', async () => {
		const run = controlled(
			workflow([agent('slow'), agent('fast'), agent('next', { needs: ['fast'] })]),
		)
		await run.finish('fast')
		expect(run.running()).toEqual(['slow', 'next'])
		await run.finish('next')
		expect(run.isDone()).toBe(false)
		await run.finish('slow')
		expect((await run.result).status).toBe('completed')
	})

	it.each([1, 2, 3, 5])('should keep exactly %i steps running at the peak', async (limit) => {
		let running = 0
		let peak = 0
		const order: string[] = []
		const ids = Array.from({ length: 9 }, (_, index) => `s${index}`)
		const result = await runDag({
			workflow: workflow(
				ids.map((id) => agent(id)),
				limit,
			),
			input: '',
			executeStep: async (step) => {
				order.push(step.id)
				peak = Math.max(peak, ++running)
				await flush()
				running--
				return reply('')
			},
		})
		expect(peak).toBe(limit)
		expect(order).toEqual(ids)
		expect(result.status).toBe('completed')
	})

	it('should fill a freed slot with the first ready step by definition order', async () => {
		const run = controlled(
			workflow([agent('a'), agent('late', { needs: ['a'] }), agent('b'), agent('c')], 2),
		)
		expect(run.running()).toEqual(['a', 'b'])
		await run.finish('a')
		expect(run.running()).toEqual(['b', 'late'])
		await run.finish('b')
		expect(run.running()).toEqual(['late', 'c'])
		await run.finish('late')
		await run.finish('c')
		expect((await run.result).status).toBe('completed')
	})

	it('should render approval messages and give sleeps no text', async () => {
		const seen: Record<string, string> = {}
		await runDag({
			workflow: workflow([
				{
					id: 'ok',
					type: 'approval',
					needs: [],
					join: 'all',
					message: 'Send {{input}}?',
					timeoutHours: 1,
				},
				{ id: 'nap', type: 'sleep', needs: ['ok'], join: 'all', minutes: 1 },
			]),
			input: 'it',
			executeStep: async (step, text) => {
				seen[step.id] = text
				return reply('')
			},
		})
		expect(seen).toEqual({ ok: 'Send it?', nap: '' })
	})
})

describe('runDag branches', () => {
	const branches = () =>
		workflow([
			agent('triage'),
			agent('bug', {
				needs: ['triage'],
				when: { step: 'triage', path: 'kind', op: 'equals', value: 'bug' },
			}),
			agent('idea', {
				needs: ['triage'],
				when: { step: 'triage', path: 'kind', op: 'not_equals', value: 'bug' },
			}),
			agent('any', {
				needs: ['bug', 'idea'],
				join: 'any',
				prompt: '[{{steps.bug.text}}|{{steps.idea.text}}]',
			}),
			agent('all', { needs: ['bug', 'idea'] }),
		])

	it.each([
		['bug', '[bug|]', { bug: 'completed', idea: 'skipped' }],
		['other', '[|idea]', { bug: 'skipped', idea: 'completed' }],
	])('should take one branch for %s and join it with any', async (kind, joined, expected) => {
		const prompts: Record<string, string> = {}
		const result = await runDag({
			workflow: branches(),
			input: '',
			executeStep: async (step, text) => {
				prompts[step.id] = text
				return reply(step.id, { kind })
			},
		})
		expect(result.status).toBe('completed')
		expect(statuses(result.outcomes)).toEqual({
			triage: 'completed',
			...expected,
			any: 'completed',
			all: 'skipped',
		})
		expect(prompts.any).toBe(joined)
	})

	it('should wait for every need before an any join runs', async () => {
		const run = controlled(
			workflow([agent('a'), agent('b'), agent('j', { needs: ['a', 'b'], join: 'any' })]),
		)
		await run.finish('a')
		expect(run.running()).toEqual(['b'])
		await run.finish('b')
		expect(run.running()).toEqual(['j'])
		await run.finish('j')
		await run.result
	})

	it('should propagate skips through both joins and report each before its dependents', async () => {
		const events: string[] = []
		const never = { step: 'a', op: 'equals', value: 'no' } as const
		const result = await runDag({
			workflow: workflow([
				agent('a'),
				agent('s1', { needs: ['a'], when: never }),
				agent('s2', { needs: ['a'], when: never }),
				agent('all', { needs: ['a', 's1'] }),
				agent('any', { needs: ['s1', 's2'], join: 'any' }),
				agent('tail', { needs: ['any'] }),
				agent('reads_skipped', {
					needs: ['a', 's1'],
					join: 'any',
					when: { step: 's1', op: 'not_equals', value: 'x' },
				}),
				agent('root_any', { join: 'any' }),
			]),
			input: '',
			executeStep: async (step) => {
				events.push(`run ${step.id}`)
				return reply('yes')
			},
			onSettled: async (step, outcome) => {
				await flush()
				events.push(`${outcome.status} ${step.id}`)
			},
		})
		expect(result.status).toBe('completed')
		expect(statuses(result.outcomes)).toEqual({
			a: 'completed',
			s1: 'skipped',
			s2: 'skipped',
			all: 'skipped',
			any: 'skipped',
			tail: 'skipped',
			reads_skipped: 'skipped',
			root_any: 'completed',
		})
		expect(events.slice(0, 2)).toEqual(['run a', 'run root_any'])
		expect(events.indexOf('skipped any')).toBeGreaterThan(events.indexOf('skipped s2'))
		expect(events.indexOf('skipped tail')).toBeGreaterThan(events.indexOf('skipped any'))
		expect(events).toHaveLength(8)
	})
})

describe('runDag failures', () => {
	it('should stop at a fatal failure and leave later steps out', async () => {
		const onSettled = vi.fn(async () => {})
		const result = await runDag({
			workflow: workflow([agent('a'), agent('b', { needs: ['a'] }), agent('c')], 1),
			input: '',
			executeStep: async () => {
				throw new WorkflowStepError('refused', 42)
			},
			onSettled,
		})
		expect(result).toEqual({
			status: 'failed',
			stepId: 'a',
			error: 'refused',
			outcomes: { a: { status: 'failed', error: 'refused', costMicroUsd: 42 } },
		})
		expect(onSettled).not.toHaveBeenCalled()
	})

	it('should wait for running steps, start nothing new and keep the first failure', async () => {
		const run = controlled(
			workflow([
				agent('a'),
				agent('b'),
				agent('c'),
				agent('after_c', { needs: ['c'] }),
				agent('skip', { needs: ['c'], when: { step: 'c', op: 'equals', value: 'no' } }),
			]),
		)
		await run.fail('b', new Error('first'))
		expect(run.isDone()).toBe(false)
		await run.fail('a', new Error('second'))
		expect(run.isDone()).toBe(false)
		await run.finish('c')
		const result = await run.result
		expect(result).toMatchObject({ status: 'failed', stepId: 'b', error: 'first' })
		expect(statuses(result.outcomes)).toEqual({ a: 'failed', b: 'failed', c: 'completed' })
		expect(run.started).toEqual(['a', 'b', 'c'])
	})

	const approval = (id: string): WorkflowStep => ({
		id,
		type: 'approval',
		needs: [],
		join: 'all',
		message: 'ok?',
		timeoutHours: 168,
	})
	const sleep = (id: string): WorkflowStep => ({
		id,
		type: 'sleep',
		needs: [],
		join: 'all',
		minutes: 10_080,
	})

	it('should not wait for an approval or sleep once the run has failed', async () => {
		const run = controlled(workflow([approval('ask'), sleep('nap'), agent('a')]))
		await run.fail('a', new Error('broken'))
		expect(run.isDone()).toBe(true)
		expect(run.running()).toEqual(['ask', 'nap'])
		expect(await run.result).toEqual({
			status: 'failed',
			stepId: 'a',
			error: 'broken',
			outcomes: { a: { status: 'failed', error: 'broken', costMicroUsd: 0 } },
		})
	})

	it('should ignore abandoned steps that settle after the run returned', async () => {
		const unhandled = vi.fn((event: Event) => event.preventDefault())
		addEventListener('unhandledrejection', unhandled)
		try {
			const run = controlled(
				workflow([
					approval('ask'),
					sleep('nap'),
					agent('a'),
					agent('after_nap', { needs: ['nap'] }),
				]),
			)
			await run.fail('a', new Error('broken'))
			const result = await run.result
			const before = structuredClone(result)
			await run.fail('ask', new Error('timed out'))
			await run.finish('nap')
			await flush()
			expect(result).toEqual(before)
			expect(run.started).toEqual(['ask', 'nap', 'a'])
			expect(unhandled).not.toHaveBeenCalled()
		} finally {
			removeEventListener('unhandledrejection', unhandled)
		}
	})

	it('should still wait for a running agent, ignoring abandoned steps meanwhile', async () => {
		const run = controlled(workflow([approval('ask'), sleep('nap'), agent('a'), agent('b')]))
		await run.fail('a', new Error('broken'))
		expect(run.isDone()).toBe(false)
		await run.finish('ask')
		await run.fail('nap', new Error('late'))
		expect(run.isDone()).toBe(false)
		await run.finish('b')
		const result = await run.result
		expect(result).toMatchObject({ status: 'failed', stepId: 'a', error: 'broken' })
		expect(result.outcomes.b).toEqual({ status: 'completed', result: reply('b') })
		expect(statuses(result.outcomes)).toEqual({ a: 'failed', b: 'completed' })
	})

	it.each([approval('x'), sleep('x')])(
		'should wait for a running agent when the $type itself fails',
		async (step) => {
			const run = controlled(workflow([step, agent('b')]))
			await run.fail('x', new Error('timed out'))
			expect(run.isDone()).toBe(false)
			await run.finish('b')
			const result = await run.result
			expect(result).toMatchObject({ status: 'failed', stepId: 'x', error: 'timed out' })
			expect(statuses(result.outcomes)).toEqual({ x: 'failed', b: 'completed' })
		},
	)

	it('should go on after a continue step fails, treating it as skipped', async () => {
		const settled: [string, StepOutcome][] = []
		const prompts: Record<string, string> = {}
		const result = await runDag({
			workflow: workflow([
				agent('bad', { onError: 'continue' }),
				agent('good'),
				agent('all', { needs: ['bad', 'good'] }),
				agent('any', {
					needs: ['bad', 'good'],
					join: 'any',
					prompt: '[{{steps.bad.text}}{{steps.good.text}}]',
				}),
			]),
			input: '',
			executeStep: async (step, text) => {
				prompts[step.id] = text
				if (step.id === 'bad') throw new WorkflowStepError('flaky', 9)
				return reply(step.id)
			},
			onSettled: async (step, outcome) => {
				settled.push([step.id, outcome])
			},
		})
		expect(result.status).toBe('completed')
		expect(statuses(result.outcomes)).toEqual({
			bad: 'failed',
			good: 'completed',
			all: 'skipped',
			any: 'completed',
		})
		expect(prompts.any).toBe('[good]')
		expect(settled).toEqual([
			['bad', { status: 'failed', error: 'flaky', costMicroUsd: 9 }],
			['all', { status: 'skipped' }],
		])
	})

	it.each<WorkflowStep>([
		{ id: 'x', type: 'approval', needs: [], join: 'all', message: 'ok?', timeoutHours: 1 },
		{ id: 'x', type: 'sleep', needs: [], join: 'all', minutes: 1 },
	])('should always treat a failed $type as fatal', async (step) => {
		const result = await runDag({
			workflow: workflow([step]),
			input: '',
			executeStep: () => Promise.reject(new Error('timed out')),
		})
		expect(result).toMatchObject({ status: 'failed', stepId: 'x', error: 'timed out' })
	})

	it('should handle synchronous throws and values that are not errors', async () => {
		const result = await runDag({
			workflow: workflow([agent('a'), agent('b')]),
			input: '',
			executeStep: () => {
				throw 'plain'
			},
		})
		expect(result).toEqual({
			status: 'failed',
			stepId: 'a',
			error: 'plain',
			outcomes: { a: { status: 'failed', error: 'plain', costMicroUsd: 0 } },
		})
	})

	it('should fail the step whose template cannot be rendered', async () => {
		const result = await runDag({
			workflow: workflow([agent('a'), agent('b', { needs: ['a'], prompt: '{{steps.a.output}}' })]),
			input: '',
			executeStep: async () => reply('', { big: 1n }),
		})
		expect(result).toMatchObject({ status: 'failed', stepId: 'b' })
		expect(statuses(result.outcomes)).toEqual({ a: 'completed', b: 'failed' })
	})

	it('should fail the run when reporting an outcome fails, keeping the cost', async () => {
		const result = await runDag({
			workflow: workflow([agent('a', { onError: 'continue' }), agent('b', { needs: ['a'] })]),
			input: '',
			executeStep: () => Promise.reject(new WorkflowStepError('flaky', 9)),
			onSettled: () => Promise.reject(new Error('storage down')),
		})
		expect(result).toEqual({
			status: 'failed',
			stepId: 'a',
			error: 'storage down',
			outcomes: { a: { status: 'failed', error: 'storage down', costMicroUsd: 9 } },
		})
	})
})

describe('runDag on malformed graphs', () => {
	const run = (steps: WorkflowStep[]) =>
		runDag({ workflow: workflow(steps), input: '', executeStep: async () => reply('') })

	it('should fail on a cycle after running what it can', async () => {
		const result = await run([
			agent('a'),
			agent('b', { needs: ['c'] }),
			agent('c', { needs: ['b'] }),
		])
		expect(result).toMatchObject({ status: 'failed', stepId: 'b' })
		expect(statuses(result.outcomes)).toEqual({ a: 'completed' })
	})

	it('should fail on a self need, an unknown need and a duplicate id', async () => {
		expect(await run([agent('a', { needs: ['a'] })])).toMatchObject({ status: 'failed' })
		expect(await run([agent('a', { needs: ['ghost'] })])).toMatchObject({ status: 'failed' })
		expect(await run([agent('a'), agent('a')])).toMatchObject({
			status: 'failed',
			stepId: 'a',
			outcomes: {},
		})
	})
})

describe('runDag replay', () => {
	const definition = workflow(
		[
			agent('a'),
			agent('b', { onError: 'continue' }),
			agent('c'),
			agent('d', { needs: ['a', 'b'], join: 'any', prompt: '{{steps.a.text}}{{steps.b.text}}' }),
			agent('e', { needs: ['b', 'c'] }),
			agent('f', { needs: ['c'], when: { step: 'c', op: 'equals', value: 'nope' } }),
			agent('g', { needs: ['d', 'e', 'f'], join: 'any', prompt: '{{steps.d.text}}!' }),
			agent('h', { needs: ['a', 'c'], prompt: '{{steps.c.text}}{{steps.a.text}}' }),
		],
		3,
	)

	/** A small seeded generator, so a failing order can be repeated. */
	function seeded(seed: number) {
		let state = seed
		return () => {
			state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
			return state / 2_147_483_648
		}
	}

	async function runShuffled(seed: number) {
		const random = seeded(seed)
		const run = controlled(definition)
		const finished: string[] = []
		while (!run.isDone()) {
			const running = run.running()
			const id = running[Math.floor(random() * running.length)]
			if (!id) throw new Error('nothing is running')
			finished.push(id)
			if (id === 'b') await run.fail(id, new WorkflowStepError('flaky', 3))
			else await run.finish(id, reply(`${id}(${run.prompts[id]})`))
		}
		return { result: await run.result, prompts: run.prompts, order: finished.join() }
	}

	it('should reach the same result whatever order steps resolve in', async () => {
		const first = await runShuffled(1)
		expect(statuses(first.result.outcomes)).toEqual({
			a: 'completed',
			b: 'failed',
			c: 'completed',
			d: 'completed',
			e: 'skipped',
			f: 'skipped',
			g: 'completed',
			h: 'completed',
		})
		const orders = new Set([first.order])
		for (let seed = 2; seed <= 40; seed++) {
			const next = await runShuffled(seed)
			orders.add(next.order)
			expect(JSON.stringify(next.result)).toBe(JSON.stringify(first.result))
			expect(next.prompts).toEqual(first.prompts)
		}
		expect(orders.size).toBeGreaterThan(5)
	})

	it('should replay from cached results without running finished steps again', async () => {
		const cache = new Map<string, StepResult>()
		const ran: string[] = []
		const attempt = (crashAt?: string) =>
			runDag({
				workflow: workflow([
					agent('a'),
					agent('b', { needs: ['a'], prompt: '{{steps.a.text}}' }),
					agent('c', { needs: ['b'], prompt: '{{steps.b.text}}' }),
				]),
				input: '',
				executeStep: async (step, text) => {
					const cached = cache.get(step.id)
					if (cached) return cached
					if (step.id === crashAt) throw new Error('evicted')
					ran.push(step.id)
					const result = reply(`${step.id}<${text}>`)
					cache.set(step.id, result)
					return result
				},
			})
		await attempt('c')
		const replayed = await attempt()
		expect(ran).toEqual(['a', 'b', 'c'])
		expect(replayed.outcomes.c).toEqual({ status: 'completed', result: reply('c<b<a<a>>>') })
	})
})
