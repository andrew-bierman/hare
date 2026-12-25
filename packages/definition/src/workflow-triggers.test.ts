import { describe, expect, it } from 'vitest'
import { AgentDefinitionV1 } from './schema'

const workflow = (name: string, webhook?: boolean) => ({
	name,
	steps: [{ id: 'a', type: 'agent' as const, prompt: '{{input}}' }],
	...(webhook === undefined ? {} : { triggers: { webhook } }),
})
const parse = (workflows: unknown[]) =>
	AgentDefinitionV1.safeParse({
		name: 'A',
		model: { id: '@cf/test/model' },
		instructions: 'Be helpful.',
		workflows,
	})

describe('workflow triggers', () => {
	it('should leave the webhook trigger off by default', () => {
		expect(parse([workflow('one')]).data?.workflows[0]?.triggers).toEqual({ webhook: false })
	})

	it('should accept one webhook workflow beside others', () => {
		expect(parse([workflow('one'), workflow('two', true)]).success).toBe(true)
	})

	it('should reject a second webhook workflow at its own path', () => {
		const result = parse([workflow('one', true), workflow('two'), workflow('three', true)])
		expect(result.error?.issues).toMatchObject([
			{ path: ['workflows', 2, 'triggers', 'webhook'], message: expect.stringContaining('"one"') },
		])
	})
})
