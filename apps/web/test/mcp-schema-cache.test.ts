import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { withCachedJsonSchema } from '../src/lib/mcp.server'

describe('withCachedJsonSchema', () => {
	it('converts input and output JSON Schema once and keeps original validation', async () => {
		const base = z.object({ name: z.string().min(1), count: z.number().int().optional() })
		const original = base['~standard']
		let inputCalls = 0
		let outputCalls = 0
		const counting = {
			'~standard': {
				...original,
				jsonSchema: {
					input: (options: Parameters<typeof original.jsonSchema.input>[0]) => {
						inputCalls += 1
						return original.jsonSchema.input(options)
					},
					output: (options: Parameters<typeof original.jsonSchema.output>[0]) => {
						outputCalls += 1
						return original.jsonSchema.output(options)
					},
				},
			},
		} as unknown as typeof base
		const cached = withCachedJsonSchema(counting)
		const options = { target: 'draft-2020-12' } as const

		const inputFirst = cached['~standard'].jsonSchema.input(options)
		const inputSecond = cached['~standard'].jsonSchema.input(options)
		const outputFirst = cached['~standard'].jsonSchema.output(options)
		const outputSecond = cached['~standard'].jsonSchema.output(options)

		expect(inputFirst).toBe(inputSecond)
		expect(outputFirst).toBe(outputSecond)
		expect(inputCalls).toBe(1)
		expect(outputCalls).toBe(1)
		expect(inputFirst.type).toBe('object')
		expect(outputFirst.type).toBe('object')

		await expect(Promise.resolve(cached['~standard'].validate({ name: 'ok' }))).resolves.toEqual({
			value: { name: 'ok' },
		})
		const invalid = await cached['~standard'].validate({ name: '' })
		expect(invalid.issues?.length).toBeGreaterThan(0)
	})
})
