import { tool } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
	approvalProblem,
	executionOutput,
	isToolErrorResult,
	sandboxTool,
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
