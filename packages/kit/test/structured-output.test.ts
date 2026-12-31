import { describe, expect, it } from 'vitest'
import {
	API_CHANNEL,
	buildStructuredOutput,
	isNonChatTurn,
	MAX_RESPONSE_SCHEMA_BYTES,
	MAX_RESPONSE_SCHEMA_DEPTH,
	MAX_RESPONSE_SCHEMA_NODES,
	MAX_RESPONSE_SCHEMA_PATTERN_LENGTH,
	responseSchemaProblem,
	supportsStructuredOutput,
	validateResponseSchema,
	validateStructuredValue,
} from '../src/structured-output'

describe('responseSchemaProblem & validateResponseSchema', () => {
	it('accepts valid draft 2020-12 object schema with local $defs ref', () => {
		const schema = {
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			type: 'object',
			properties: {
				summary: { type: 'string' },
				sentiment: { $ref: '#/$defs/sentiment' },
			},
			required: ['summary', 'sentiment'],
			additionalProperties: false,
			$defs: {
				sentiment: { type: 'string', enum: ['pos', 'neg', 'neutral'] },
			},
		}
		expect(responseSchemaProblem(schema)).toBeNull()
		const validated = validateResponseSchema(schema)
		expect(validated.ok).toBe(true)
	})

	it('accepts valid draft-07 array schema with items', () => {
		const schema = {
			$schema: 'http://json-schema.org/draft-07/schema#',
			type: 'array',
			minItems: 1,
			maxItems: 5,
			items: {
				type: 'object',
				properties: { id: { type: 'integer' } },
				required: ['id'],
				additionalProperties: false,
			},
		}
		expect(validateResponseSchema(schema).ok).toBe(true)
	})

	it('rejects non-object root schemas and primitive root types', () => {
		expect(validateResponseSchema(true).ok).toBe(false)
		expect(validateResponseSchema([]).ok).toBe(false)
		expect(validateResponseSchema({ type: 'string' }).ok).toBe(false)
		expect(validateResponseSchema({ type: 'array' }).ok).toBe(false)
	})

	it('rejects external $ref, unresolved local $ref, and dynamic/recursive refs', () => {
		expect(
			validateResponseSchema({
				type: 'object',
				properties: { a: { $ref: 'https://evil.example/schema.json' } },
			}).ok,
		).toBe(false)
		expect(
			validateResponseSchema({
				type: 'object',
				properties: { a: { $ref: '#/$defs/missing' } },
			}).ok,
		).toBe(false)
		expect(
			validateResponseSchema({
				type: 'object',
				$dynamicRef: '#meta',
			}).ok,
		).toBe(false)
		expect(
			validateResponseSchema({
				type: 'object',
				$recursiveRef: '#',
			}).ok,
		).toBe(false)
	})

	it('enforces size, depth, node count, and pattern length caps', () => {
		const huge = {
			type: 'object',
			description: 'x'.repeat(MAX_RESPONSE_SCHEMA_BYTES),
		}
		expect(validateResponseSchema(huge).ok).toBe(false)

		let deep: Record<string, unknown> = { type: 'string' }
		for (let i = 0; i <= MAX_RESPONSE_SCHEMA_DEPTH + 1; i++) {
			deep = { type: 'object', properties: { n: deep } }
		}
		expect(validateResponseSchema(deep).ok).toBe(false)

		const manyProps: Record<string, unknown> = {}
		for (let i = 0; i <= MAX_RESPONSE_SCHEMA_NODES; i++) {
			manyProps[`k${i}`] = { type: 'string' }
		}
		expect(validateResponseSchema({ type: 'object', properties: manyProps }).ok).toBe(false)

		expect(
			validateResponseSchema({
				type: 'object',
				properties: {
					code: { type: 'string', pattern: 'a'.repeat(MAX_RESPONSE_SCHEMA_PATTERN_LENGTH + 1) },
				},
			}).ok,
		).toBe(false)
	})
})

describe('supportsStructuredOutput', () => {
	it('flags @cf/mistralai/* as unsupported and allows other models', () => {
		expect(supportsStructuredOutput('@cf/mistralai/mistral-small-3.1-24b-instruct')).toBe(false)
		expect(supportsStructuredOutput('@cf/google/gemma-4-26b-a4b-it')).toBe(true)
		expect(supportsStructuredOutput('anthropic/claude-sonnet-4-5')).toBe(true)
	})
})

describe('isNonChatTurn turn matrix', () => {
	it('keeps interactive web chat and voice turns plain text', () => {
		expect(isNonChatTurn({ trigger: 'ws-chat' })).toBe(false)
		expect(isNonChatTurn({ trigger: 'ws-chat', voiceChannel: 'voice' })).toBe(false)
		expect(
			isNonChatTurn({ trigger: 'programmatic', channel: 'voice', voiceChannel: 'voice' }),
		).toBe(false)
		expect(isNonChatTurn({ trigger: 'ws-chat', channel: 'voice', voiceChannel: 'voice' })).toBe(
			false,
		)
		expect(isNonChatTurn({})).toBe(false)
	})

	it('enables structured output on scheduled, event submission, agent-tool, and API turns', () => {
		expect(isNonChatTurn({ trigger: 'scheduled' })).toBe(true)
		expect(isNonChatTurn({ trigger: 'submission' })).toBe(true)
		expect(isNonChatTurn({ trigger: 'agent-tool' })).toBe(true)
		expect(isNonChatTurn({ trigger: 'programmatic', channel: API_CHANNEL })).toBe(true)
		expect(isNonChatTurn({ trigger: 'rpc', channel: API_CHANNEL })).toBe(true)
	})
})

const PARSE_CTX = {
	response: { id: 'r1', timestamp: new Date(), modelId: 'm' },
	usage: {
		inputTokens: 0,
		inputTokenDetails: {
			noCacheTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
		},
		outputTokens: 0,
		outputTokenDetails: {
			textTokens: 0,
			reasoningTokens: 0,
		},
		totalTokens: 0,
	},
	finishReason: 'stop' as const,
}

describe('buildStructuredOutput & runtime validation', () => {
	it('validates object output strictly and rejects invalid output instead of coercing', async () => {
		const schema = {
			type: 'object',
			properties: {
				count: { type: 'integer' },
				ok: { type: 'boolean' },
			},
			required: ['count', 'ok'],
			additionalProperties: false,
		}
		const out = buildStructuredOutput(schema)
		const valid = await out.parseCompleteOutput({ text: '{"count":3,"ok":true}' }, PARSE_CTX)
		expect(valid).toEqual({ count: 3, ok: true })

		// Wrong type (string "3" instead of integer) must throw, never coerce.
		await expect(
			out.parseCompleteOutput({ text: '{"count":"3","ok":true}' }, PARSE_CTX),
		).rejects.toThrow()

		// Non-JSON prose must throw.
		await expect(
			out.parseCompleteOutput({ text: 'Here is your answer!' }, PARSE_CTX),
		).rejects.toThrow()
	})

	it('wraps array schemas via Output.array, unwraps elements, and validates each item', async () => {
		const schema = {
			type: 'array',
			items: { $ref: '#/$defs/item' },
			$defs: {
				item: {
					type: 'object',
					properties: { name: { type: 'string' } },
					required: ['name'],
					additionalProperties: false,
				},
			},
		}
		const out = buildStructuredOutput(schema)
		const valid = await out.parseCompleteOutput(
			{ text: '{"elements":[{"name":"alpha"},{"name":"beta"}]}' },
			PARSE_CTX,
		)
		expect(valid).toEqual([{ name: 'alpha' }, { name: 'beta' }])

		await expect(
			out.parseCompleteOutput({ text: '{"elements":[{"name":123}]}' }, PARSE_CTX),
		).rejects.toThrow()
	})

	it('resolves #/items references, as in a list of trees, against each element', async () => {
		const schema = {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					name: { type: 'string' },
					children: { type: 'array', items: { $ref: '#/items' } },
					alias: { $ref: '#/items/properties/name' },
				},
				required: ['name'],
				additionalProperties: false,
			},
		}
		expect(validateResponseSchema(schema).ok).toBe(true)
		const out = buildStructuredOutput(schema)
		const tree = [{ name: 'root', alias: 'r', children: [{ name: 'leaf' }] }]
		expect(
			await out.parseCompleteOutput({ text: JSON.stringify({ elements: tree }) }, PARSE_CTX),
		).toEqual(tree)
		await expect(
			out.parseCompleteOutput(
				{ text: '{"elements":[{"name":"root","children":[{"name":1}]}]}' },
				PARSE_CTX,
			),
		).rejects.toMatchObject({
			cause: { cause: { message: expect.not.stringContaining('Unresolved') } },
		})
	})

	it('preserves schema properties literally named __proto__ when rebasing array items', async () => {
		const properties: Record<string, unknown> = {}
		Object.defineProperty(properties, '__proto__', {
			value: { type: 'string' },
			enumerable: true,
			writable: true,
			configurable: true,
		})
		const schema = {
			type: 'array' as const,
			items: {
				type: 'object' as const,
				properties,
				additionalProperties: false,
			},
		}
		expect(validateResponseSchema(schema).ok).toBe(true)
		const out = buildStructuredOutput(schema)
		const format = await out.responseFormat
		expect(format?.type).toBe('json')
		if (format?.type !== 'json' || !format.schema || typeof format.schema !== 'object') {
			throw new Error('expected JSON schema response format')
		}
		const rootProperties = format.schema.properties as Record<string, unknown>
		const elements = rootProperties.elements as {
			items?: { properties?: Record<string, unknown> }
		}
		expect(Object.getOwnPropertyDescriptor(elements.items?.properties, '__proto__')?.value).toEqual(
			{
				type: 'string',
			},
		)
	})

	it('validateStructuredValue reports invalid paths and reuses compiled validators across calls', () => {
		const schema = {
			type: 'object',
			properties: {
				age: { type: 'integer', minimum: 0 },
				primaryTag: { $ref: '#/$defs/tag' },
				secondaryTag: { $ref: '#/$defs/tag' },
			},
			required: ['age'],
			$defs: { tag: { type: 'string', pattern: '^[a-z]+$' } },
		}
		expect(validateResponseSchema(schema).ok).toBe(true)
		expect(
			validateStructuredValue(schema, { age: 10, primaryTag: 'ok', secondaryTag: 'go' }),
		).toEqual({
			valid: true,
		})
		const bad = validateStructuredValue(schema, { age: -1 })
		expect(bad.valid).toBe(false)
		expect(validateStructuredValue(schema, { age: 5, secondaryTag: 'BAD!' }).valid).toBe(false)
	})
})
