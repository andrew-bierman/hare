import { parseDefinition } from '@hare/definition'
import { responseSchemaProblem } from '@hare/kit/browser'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ContextBlocksSummaryBar } from '../src/components/agent-settings/context-sections'
import { ResponseSchemaField } from '../src/components/agent-settings/response-schema-field'
import { ToolsSummaryBar } from '../src/components/agent-settings/tools-section'
import {
	formatSchemaBytes,
	inspectResponseSchema,
	MAX_RESPONSE_SCHEMA_BYTES,
	RESPONSE_SCHEMA_PRESETS,
	summarizeContextBlocks,
	summarizeToolCapabilities,
} from '../src/lib/response-schema-ui'

describe('response schema presets and budget diagnostics', () => {
	it('provides starter presets that all pass responseSchemaProblem validation', () => {
		expect(RESPONSE_SCHEMA_PRESETS.length).toBeGreaterThanOrEqual(3)
		for (const preset of RESPONSE_SCHEMA_PRESETS) {
			expect(responseSchemaProblem(preset.schema)).toBeNull()
		}
	})

	it('measures byte size, limit state, and field counts accurately', () => {
		const schema = RESPONSE_SCHEMA_PRESETS[0].schema
		const text = JSON.stringify(schema, null, 2)
		const stats = inspectResponseSchema(text, schema)
		expect(stats.bytes).toBeGreaterThan(0)
		expect(stats.overLimit).toBe(false)
		expect(stats.rootType).toBe('object')
		expect(stats.propertyCount).toBe(2)
		expect(stats.requiredCount).toBe(2)

		expect(formatSchemaBytes(512)).toBe('512 B')
		expect(formatSchemaBytes(2048)).toBe('2.0 KiB')
		expect(inspectResponseSchema('x'.repeat(MAX_RESPONSE_SCHEMA_BYTES + 1), null).overLimit).toBe(
			true,
		)
	})
})

describe('tool capabilities and context block summaries', () => {
	it('summarizes Always, Ask, and Off tool group states', () => {
		const def = parseDefinition({
			name: 'Helper',
			model: { id: '@cf/google/gemma-4-26b-a4b-it' },
			instructions: 'Be helpful.',
			tools: {
				webSearch: true,
				webFetch: true,
				reminders: false,
				historySearch: true,
				workspace: true,
				codeExecution: false,
				browser: false,
				approval: {
					webSearch: 'ask',
					webFetch: 'always',
					reminders: 'always',
					historySearch: 'always',
					workspace: 'ask',
					codeExecution: 'ask',
					browser: 'ask',
				},
			},
		})
		expect(summarizeToolCapabilities(def.tools)).toEqual({
			total: 7,
			enabled: 4,
			alwaysCount: 2,
			askCount: 2,
			offCount: 3,
		})
	})

	it('aggregates custom context block counts, tokens, and initial characters', () => {
		const budget = summarizeContextBlocks([
			{
				label: 'persona',
				description: 'Voice',
				maxTokens: 1500,
				writable: false,
				initial: 'Be crisp.',
			},
			{
				label: 'notes',
				description: 'Scratchpad',
				maxTokens: 2000,
				writable: true,
				initial: '',
			},
		])
		expect(budget).toEqual({
			count: 2,
			maxCount: 4,
			writableCount: 1,
			readOnlyCount: 1,
			totalMaxTokens: 3500,
			totalInitialChars: 9,
		})
	})
})

describe('Capabilities UX SSR markup', () => {
	it('renders ResponseSchemaField with starter presets, byte budget, and view mode controls', () => {
		const schema = RESPONSE_SCHEMA_PRESETS[0].schema
		const html = renderToStaticMarkup(
			createElement(ResponseSchemaField, {
				value: schema,
				onChange: () => undefined,
				modelId: 'openai/gpt-5',
				fallbackId: 'openai/gpt-5',
				disabled: false,
			}),
		)
		expect(html).toContain('data-response-schema-field')
		expect(html).toContain('Starters:')
		expect(html).toContain('Summary')
		expect(html).toContain('Classification')
		expect(html).toContain('Action items')
		expect(html).toContain('2 fields · 2 required')
		expect(html).toContain('Preview')
		expect(html).toContain('Format')
	})

	it('renders ToolsSummaryBar and ContextBlocksSummaryBar cleanly', () => {
		const toolsHtml = renderToStaticMarkup(
			createElement(ToolsSummaryBar, {
				summary: { total: 7, enabled: 4, alwaysCount: 2, askCount: 2, offCount: 3 },
				disabled: false,
				onApplyBulk: () => undefined,
			}),
		)
		expect(toolsHtml).toContain('4 / 7 tools enabled')
		expect(toolsHtml).toContain('2 Always')
		expect(toolsHtml).toContain('2 Ask')
		expect(toolsHtml).toContain('3 Off')
		expect(toolsHtml).toContain('All Ask')

		const blocksHtml = renderToStaticMarkup(
			createElement(ContextBlocksSummaryBar, {
				budget: {
					count: 2,
					maxCount: 4,
					writableCount: 1,
					readOnlyCount: 1,
					totalMaxTokens: 3500,
					totalInitialChars: 9,
				},
			}),
		)
		expect(blocksHtml).toContain('2 / 4 blocks')
		expect(blocksHtml).toContain('3,500 max tokens')
		expect(blocksHtml).toContain('1 writable')
		expect(blocksHtml).toContain('1 read-only')
	})
})
