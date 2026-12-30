import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ModelCombobox, ModelList } from '../src/components/model-combobox'
import { orgByok } from '../src/lib/byok'
import { modelProviderBadge } from '../src/lib/model-combobox'
import { formatWorkflowConditionSummary } from '../src/lib/workflow-controls'

describe('modelProviderBadge', () => {
	it('maps known vendor prefixes and falls back cleanly', () => {
		expect(modelProviderBadge('@cf/google/gemma-4-26b-a4b-it')).toBe('Cloudflare')
		expect(modelProviderBadge('openai/gpt-5')).toBe('OpenAI')
		expect(modelProviderBadge('anthropic/claude-sonnet-4-5')).toBe('Anthropic')
		expect(modelProviderBadge('google/gemini-2.5-pro')).toBe('Google')
		expect(modelProviderBadge('minimax/speech-2.8-hd')).toBe('MiniMax')
		expect(modelProviderBadge('custom-vendor/model-1')).toBe('Custom-vendor')
		expect(modelProviderBadge('plain-model')).toBeNull()
		expect(modelProviderBadge('')).toBeNull()
	})
})

describe('formatWorkflowConditionSummary', () => {
	it('formats reply text, structured JSON typed values, and exists checks clearly', () => {
		expect(
			formatWorkflowConditionSummary({ step: 'triage', op: 'contains', value: 'urgent' }),
		).toMatchObject({
			target: 'triage reply',
			verb: 'contains',
			valueDisplay: '"urgent"',
			valueKind: 'string',
			sentence: 'Runs only when triage reply contains "urgent".',
		})

		expect(
			formatWorkflowConditionSummary({
				step: 'score',
				path: 'confidence',
				op: 'equals',
				value: 5,
			}),
		).toMatchObject({
			target: 'score.confidence',
			verb: 'equals',
			valueDisplay: '5',
			valueKind: 'number',
			sentence: 'Runs only when score.confidence equals 5.',
		})

		expect(
			formatWorkflowConditionSummary({
				step: 'check',
				path: 'ok',
				op: 'not_equals',
				value: true,
			}),
		).toMatchObject({
			valueDisplay: 'true',
			valueKind: 'boolean',
		})

		expect(
			formatWorkflowConditionSummary({ step: 'extract', path: 'items.0.id', op: 'exists' }),
		).toEqual({
			target: 'extract.items.0.id',
			verb: 'is present',
			valueDisplay: null,
			valueKind: null,
			sentence: 'Runs only when extract.items.0.id is present.',
		})
	})
})

describe('ModelList UX markup', () => {
	it('renders source filter pills, provider badges, and copyable selected model ID', () => {
		const html = renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client: new QueryClient() },
				createElement(ModelList, {
					kind: 'chat',
					value: 'openai/gpt-5',
					models: [{ id: '@cf/google/gemma-4-26b-a4b-it', label: 'Gemma 4', detail: '$0.001 / M' }],
					byokModels: [
						{
							id: 'openai/gpt-5',
							label: 'GPT-5',
							provider: 'openai',
							hasKey: true,
							speakers: [],
						},
					],
					byok: orgByok('org-1', []),
					onChoose: () => undefined,
				}),
			),
		)
		expect(html).toContain('data-model-source-filter')
		expect(html).toContain('All (2)')
		expect(html).toContain('Hare credits (1)')
		expect(html).toContain('Your keys (1)')
		expect(html).toContain('Cloudflare')
		expect(html).toContain('OpenAI')
		expect(html).toContain('Selected: openai/gpt-5')
		expect(html).toContain('Copy ID')
	})

	it('keeps ModelCombobox trigger text exact without concatenating provider badge text', () => {
		const html = renderToStaticMarkup(
			createElement(ModelCombobox, {
				id: 'agent-model',
				kind: 'chat',
				value: 'cfgateway/groq/listed-model',
				models: [],
				byokModels: [],
				byok: orgByok('org-1', []),
				onChange: () => undefined,
			}),
		)
		const textContent = html.replace(/<[^>]+>/g, '')
		expect(textContent).toBe('cfgateway/groq/listed-model')
		expect(html).toContain('data-provider-badge="CF Gateway"')
	})
})
