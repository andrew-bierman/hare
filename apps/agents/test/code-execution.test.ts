import { tool, TypeValidationError } from 'ai'
import { env, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
	approvalProblem,
	createCodeExecution,
	executionOutput,
	isToolErrorResult,
	type OnToolFailure,
	sandboxTool,
	toolFailureMessage,
} from '../src/code-execution'

const pendingAction = (seq: number, args: unknown = {}) => ({
	executionId: 'exec_1',
	seq,
	connector: 'tools',
	method: 'web_search',
	args,
})

describe('approvalProblem', () => {
	it('allows only the action the person saw', () => {
		expect(approvalProblem([pendingAction(2)], 2)).toBeNull()
		expect(approvalProblem([pendingAction(3)], 2)).toContain('different action')
		expect(approvalProblem([pendingAction(0)], undefined)).toContain('different action')
		expect(approvalProblem([], 2)).toContain('no longer waiting')
	})
})

describe('executionOutput', () => {
	const options = { maxChars: 500, secrets: ['s3cret-value-123456'] }

	it('caps and redacts a result and drops the call log', () => {
		const output = executionOutput({
			...options,
			output: {
				status: 'completed',
				executionId: 'exec_1',
				result: `s3cret-value-123456 ${'x'.repeat(5_000)}`,
				calls: [],
			},
		})
		expect(output).toMatchObject({ status: 'completed', executionId: 'exec_1' })
		expect(output).not.toHaveProperty('calls')
		const text = JSON.stringify(output)
		expect(text).not.toContain('s3cret-value-123456')
		expect(text.length).toBeLessThan(1_000)
	})

	it('keeps the status and id of a paused run whose arguments are over the cap', () => {
		const output = executionOutput({
			...options,
			output: {
				status: 'paused',
				executionId: 'exec_1',
				pending: [pendingAction(0, { body: 'x'.repeat(50_000) })],
				calls: [],
			},
		})
		expect(output).toMatchObject({
			status: 'paused',
			executionId: 'exec_1',
			pending: [{ seq: 0, method: 'web_search' }],
		})
		expect(JSON.stringify(output).length).toBeLessThan(5_000)
	})
})

describe('sandboxTool', () => {
	const setup = (beforeCall?: () => Promise<void>) => {
		const ids: string[] = []
		const execute = vi.fn(async (_input: unknown, { toolCallId }: { toolCallId: string }) => {
			ids.push(toolCallId)
			return 'token s3cret-value-123456'
		})
		const wrapped = sandboxTool({
			tool: tool({ description: 'Test', inputSchema: z.object({}), execute }),
			needsApproval: true,
			secrets: () => ['s3cret-value-123456'],
			beforeCall,
		})
		// Codemode calls a tool with its arguments only.
		const run = wrapped.execute as unknown as (input: unknown) => Promise<unknown>
		return { ids, execute, wrapped, run }
	}

	it('gives each call its own id, redacts the output, and keeps the approval flag', async () => {
		const { ids, wrapped, run } = setup()
		expect(wrapped.needsApproval).toBe(true)
		expect(await run({})).not.toContain('s3cret-value-123456')
		await run({})
		expect(new Set(ids).size).toBe(2)
	})

	it('does not run the tool when the check before it refuses', async () => {
		const { execute, run } = setup(async () => {
			throw new Error('Out of credits')
		})
		await expect(run({})).rejects.toThrow('Out of credits')
		expect(execute).not.toHaveBeenCalled()
	})
})

describe('isToolErrorResult', () => {
	it('takes an MCP error result and a failed code run as failures', () => {
		expect(isToolErrorResult({ isError: true, content: [] })).toBe(true)
		expect(isToolErrorResult({ status: 'error', executionId: 'exec_1', error: 'boom' })).toBe(true)
	})

	it('leaves every other result alone', () => {
		expect(isToolErrorResult('status: error')).toBe(false)
		expect(isToolErrorResult(null)).toBe(false)
		expect(isToolErrorResult({ isError: false })).toBe(false)
		expect(isToolErrorResult({ status: 'error' })).toBe(false)
		expect(isToolErrorResult({ status: 'completed', executionId: 'exec_1' })).toBe(false)
	})
})

describe('toolFailureMessage', () => {
	const secrets = ['s3cret-value-123456']

	it('reads a thrown error, an MCP error result, a failed code run and a bare string', () => {
		expect(toolFailureMessage(new Error('boom'), [])).toBe('boom')
		expect(
			toolFailureMessage({ isError: true, content: [{ type: 'text', text: 'no such page' }] }, []),
		).toBe('no such page')
		expect(toolFailureMessage({ status: 'error', executionId: 'e', error: 'threw' }, [])).toBe(
			'threw',
		)
		expect(toolFailureMessage('refused', [])).toBe('refused')
		expect(toolFailureMessage({ isError: true }, [])).toBe('The call gave no message')
		expect(toolFailureMessage(undefined, [])).toBe('The call gave no message')
	})

	it('redacts secrets before it cuts the message short', () => {
		const text = toolFailureMessage(new Error(`${'x'.repeat(490)} ${secrets[0]}`), secrets)
		expect(text).not.toContain('s3cret')
		expect(text.length).toBeLessThanOrEqual(500)
	})

	it('leaves out the input a validation error quotes', () => {
		const error = new TypeValidationError({
			value: { note: 'my private\nnote' },
			cause: new Error('expected a number'),
		})
		for (const failure of [error, `Invalid input for tool "x": ${error.message}`]) {
			expect(toolFailureMessage(failure, [])).toContain('expected a number')
			expect(toolFailureMessage(failure, [])).not.toContain('private')
		}
	})
})

describe('onToolFailure', () => {
	it('names each call from code that failed, and the turn that ran the code', async () => {
		const stub = env.HareChat.get(env.HareChat.newUniqueId())
		await runInDurableObject(stub, async (_instance, ctx) => {
			const failures: Parameters<OnToolFailure>[0][] = []
			let turnId: string | undefined = 'turn-1'
			const wrap = (execute: () => Promise<unknown>, needsApproval = false) =>
				sandboxTool({
					tool: tool({ inputSchema: z.object({ n: z.number().optional() }), execute }),
					needsApproval,
					secrets: () => [],
				})
			const breaks = async () => {
				turnId = 'turn-2'
				throw new Error('boom')
			}
			const code = createCodeExecution({
				ctx,
				loader: env.LOADER!,
				maxChars: 1000,
				secrets: () => [],
				turnId: () => turnId,
				onToolFailure: (call) => failures.push(call),
				tools: {
					fine: wrap(async () => 'ok'),
					breaks: wrap(breaks),
					answers: wrap(async () => ({
						isError: true,
						content: [{ type: 'text', text: 'mcp said no' }],
					})),
					asks: wrap(breaks, true),
				},
			})
			const run = (body: string) =>
				code.tool.execute!({ code: `async () => { ${body} }` }, {
					toolCallId: 'call-1',
					messages: [],
				} as never) as Promise<{ status: string; executionId: string }>

			await run(
				`const quiet = (call) => call.catch(() => null)
				await tools.fine({})
				await quiet(tools.ls({ path: '/' }))
				await quiet(tools.fine({ n: 'private' }))
				await quiet(tools.answers({}))
				await quiet(tools.breaks({}))
				await quiet(tools.breaks({}))`,
			)
			expect(failures.map(({ tool, turnId }) => [tool, turnId])).toEqual([
				['ls', 'turn-1'],
				['fine', 'turn-1'],
				['answers', 'turn-1'],
				['breaks', 'turn-1'],
				// Still its own turn's, though another has begun.
				['breaks', 'turn-1'],
			])
			const said = failures.map((f) => toolFailureMessage(f.failure, []))
			expect(said).toEqual([
				'Tool "ls" not found on tools',
				expect.stringContaining('expected number'),
				'mcp said no',
				'boom',
				'boom',
			])
			expect(said.join()).not.toContain('private')

			failures.length = 0
			const paused = await run('await tools.asks({})')
			expect(paused.status).toBe('paused')
			await code.runtime.approve({ executionId: paused.executionId })
			expect(failures).toMatchObject([
				{ tool: 'asks', executionId: paused.executionId, turnId: undefined },
				{ tool: 'execute', executionId: paused.executionId, turnId: undefined },
			])
		})
	}, 30_000)
})

describe('sandboxTool onCall', () => {
	const wrap = (options: { execute: () => Promise<unknown>; beforeCall?: () => Promise<void> }) => {
		const onCall = vi.fn()
		const wrapped = sandboxTool({
			tool: tool({ description: 'Test', inputSchema: z.object({}), execute: options.execute }),
			needsApproval: false,
			secrets: () => [],
			beforeCall: options.beforeCall,
			onCall,
		})
		return { onCall, run: wrapped.execute as unknown as (input: unknown) => Promise<unknown> }
	}

	it('reports a call that answered', async () => {
		const { onCall, run } = wrap({ execute: async () => 'fine' })
		await run({})
		expect(onCall.mock.calls).toEqual([[{ failed: false }]])
	})

	it('reports a call that threw as failed, and still throws', async () => {
		const { onCall, run } = wrap({
			execute: async () => {
				throw new Error('server down')
			},
		})
		await expect(run({})).rejects.toThrow('server down')
		expect(onCall.mock.calls).toEqual([[{ failed: true }]])
	})

	it('reports an MCP error result as failed, and still returns it', async () => {
		const { onCall, run } = wrap({ execute: async () => ({ isError: true, content: [] }) })
		expect(await run({})).toEqual({ isError: true, content: [] })
		expect(onCall.mock.calls).toEqual([[{ failed: true }]])
	})

	it('reports a call refused before it ran as failed', async () => {
		const { onCall, run } = wrap({
			execute: async () => 'fine',
			beforeCall: async () => {
				throw new Error('Out of budget')
			},
		})
		await expect(run({})).rejects.toThrow('Out of budget')
		expect(onCall.mock.calls).toEqual([[{ failed: true }]])
	})
})

describe('the stop signal of a code run', () => {
	type Run = (name: string, turn: AbortSignal) => Promise<{ status: string; executionId: string }>

	/** Code over three tools, each noting the signal it was given; `holds` and `also` wait to be released. */
	async function inRuntime(
		test: (runtime: {
			run: Run
			approve: (executionId: string) => Promise<unknown>
			given: Map<string, AbortSignal | undefined>
			release: (name: string) => void
		}) => Promise<void>,
	) {
		const stub = env.HareChat.get(env.HareChat.newUniqueId())
		await runInDurableObject(stub, async (_instance, ctx) => {
			const given = new Map<string, AbortSignal | undefined>()
			const gates = new Map<string, () => void>()
			const noting = ({ name, held }: { name: string; held?: boolean }) =>
				sandboxTool({
					tool: tool({
						inputSchema: z.object({}),
						execute: async (_input, { abortSignal }) => {
							if (held)
								await new Promise<void>((resolve) => {
									gates.set(name, resolve)
									given.set(name, abortSignal)
								})
							else given.set(name, abortSignal)
							return name
						},
					}),
					needsApproval: name === 'asks',
					secrets: () => [],
				})
			const code = createCodeExecution({
				ctx,
				loader: env.LOADER!,
				maxChars: 1000,
				secrets: () => [],
				tools: {
					asks: noting({ name: 'asks' }),
					holds: noting({ name: 'holds', held: true }),
					also: noting({ name: 'also', held: true }),
				},
			})
			await test({
				given,
				release: (name) => gates.get(name)?.(),
				approve: (executionId) => code.runtime.approve({ executionId }),
				run: (name, turn) =>
					code.tool.execute!({ code: `async () => await tools.${name}({})` }, {
						toolCallId: name,
						messages: [],
						abortSignal: turn,
					} as never) as ReturnType<Run>,
			})
		})
	}

	it('is its own run’s, when two overlap', async () => {
		await inRuntime(async ({ run, given, release }) => {
			const background = new AbortController()
			const turn = new AbortController()
			const first = run('holds', background.signal)
			const second = run('also', turn.signal)
			await vi.waitFor(() => expect(given.size).toBe(2))
			turn.abort()
			expect(given.get('holds')?.aborted).toBe(false)
			expect(given.get('also')?.aborted).toBe(true)
			release('holds')
			release('also')
			await Promise.all([first, second])
		})
	}, 30_000)

	it('is no turn that ended, once an approval resumes it with another run in flight', async () => {
		await inRuntime(async ({ run, approve, given, release }) => {
			const first = new AbortController()
			const paused = await run('asks', first.signal)
			expect(paused.status).toBe('paused')
			first.abort()
			const other = new AbortController()
			const running = run('holds', other.signal)
			await vi.waitFor(() => expect(given.has('holds')).toBe(true))
			await approve(paused.executionId)
			other.abort()
			expect(given.has('asks')).toBe(true)
			expect(given.get('asks')?.aborted ?? false).toBe(false)
			release('holds')
			await running
		})
	}, 30_000)
})
