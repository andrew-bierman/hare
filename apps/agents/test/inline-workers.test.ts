import { parseDefinition } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { applyInlineWorkerOverrides } from '../src/hare-chat'

describe('inline worker overrides', () => {
	it('applies worker instructions, modelId, least-privilege tools, disables memory, and enforces depth 1', () => {
		const parent = parseDefinition({
			name: 'Orchestrator',
			model: { id: '@cf/google/gemma-4-26b-a4b-it' },
			instructions: 'Coordinate tasks.',
			memory: { enabled: true, maxTokens: 4_000 },
			tools: {
				toolSearch: true,
				webSearch: true,
				webFetch: true,
				reminders: true,
				historySearch: true,
				workspace: false,
			},
			subAgents: {
				agents: [{ agentId: 'ag_sibling', mode: 'wait' }],
				workers: [
					{
						name: 'researcher',
						description: 'Reads workspace files',
						instructions: 'Only read workspace.',
						toolsAllowlist: ['workspace', 'toolSearch'],
					},
				],
				maxConcurrent: 10,
				threadMaxSpawns: 30,
			},
		})

		const child = applyInlineWorkerOverrides(parent, {
			name: 'researcher',
			instructions: 'Only read workspace.',
			modelId: 'openai/gpt-4o',
			toolsAllowlist: ['workspace', 'toolSearch'],
		})

		expect(child.instructions).toBe('Only read workspace.')
		expect(child.model.id).toBe('openai/gpt-4o')
		expect(child.memory.enabled).toBe(false)
		expect(child.tools.workspace).toBe(true)
		expect(child.tools.toolSearch).toBe(true)
		expect(child.tools.webSearch).toBe(false)
		expect(child.tools.webFetch).toBe(false)
		expect(child.tools.reminders).toBe(false)
		expect(child.tools.historySearch).toBe(false)
		expect(child.subAgents.agents).toEqual([])
		expect(child.subAgents.workers).toEqual([])
	})
})
