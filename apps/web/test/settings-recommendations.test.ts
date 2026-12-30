import type { AgentSettings as Settings } from '@hare/core'
import { parseDefinition } from '@hare/definition'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemorySection } from '../src/components/agent-settings/context-sections'
import { AdvancedSection, AgentSection } from '../src/components/agent-settings/general-sections'
import { ModelSection } from '../src/components/agent-settings/model-section'
import {
	type RenderAdvancedGroup,
	type SettingsForm,
	useSettingsForm,
} from '../src/components/agent-settings/settings-form'
import { AdvancedGroup } from '../src/components/settings-groups'

const smallModel: Settings['options']['chat'][number] = {
	id: '@cf/qwen/qwen2.5-32b',
	label: 'Qwen 32B',
	price: { input: 200_000, output: 400_000 },
	contextWindow: 32_000,
	maxOutputTokens: 4_096,
	supportsVision: false,
	supportsStructuredOutput: false,
	supportsReasoning: false,
	cacheWrite: null,
	efforts: [],
	deprecationDate: null,
}

const baseOptions: Settings['options'] = {
	chat: [smallModel],
	tts: [],
	stt: [],
	byok: { chat: [], tts: [], stt: [], live: [] },
}

const baseByok = {
	orgId: 'org-1',
	activeProviders: new Set<string>(),
	unifiedGateways: new Set<string>(),
}

const advancedGroup: RenderAdvancedGroup = ({ group, children }) =>
	createElement(AdvancedGroup, {
		group,
		open: true,
		onOpenChange: () => {},
		customized: 0,
		hasProblem: false,
		disabled: false,
		children,
	})

function FormHarness({
	definition,
	render,
}: {
	definition: ReturnType<typeof parseDefinition>
	render: (form: SettingsForm) => ReactElement
}) {
	const form = useSettingsForm({
		definition,
		save: async () => {},
		onInvalid: () => {},
	})
	return render(form)
}

function renderWithForm(
	definition: ReturnType<typeof parseDefinition>,
	render: (form: SettingsForm) => ReactElement,
) {
	const client = new QueryClient()
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(FormHarness, { definition, render }),
		),
	)
}

describe('web agent settings recommendations & overflow warnings', () => {
	it('renders memory recommendation hint and inline overflow warning for a 32k model', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: smallModel.id },
			instructions: 'Be helpful.',
			memory: { enabled: true, maxTokens: 8_000 },
		})
		const html = renderWithForm(definition, (form) =>
			createElement(MemorySection, {
				form,
				disabled: false,
				advancedGroup,
				chatModels: baseOptions.chat,
			}),
		)
		expect(html).toContain('Recommended: 1,000 tokens (range 100–4,800 tokens).')
		expect(html).toContain('Exceeds recommended maximum (4,800 tokens) for Qwen 32B.')
	})

	it('renders compaction recommendation hints and inline overflow warning when exceeding context window', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: smallModel.id },
			instructions: 'Be helpful.',
			session: {
				compactAfterTokens: 80_000,
				keepRecentTokens: 20_000,
				overflowGuardTokens: 100_000,
			},
		})
		const html = renderWithForm(definition, (form) =>
			createElement(AdvancedSection, {
				form,
				disabled: false,
				advancedGroup,
				discards: 0,
				chatModels: baseOptions.chat,
			}),
		)
		expect(html).toContain('Recommended: 20,000 tokens (range 4,000–32,000 tokens).')
		expect(html).toContain('Exceeds Qwen 32B&#x27;s context window (32,000 tokens).')
	})

	it('renders sampling recommendations, overflow warning, and unsupported reasoning message', () => {
		const definition = parseDefinition({
			name: 'A',
			model: {
				id: smallModel.id,
				sampling: { maxOutputTokens: 8_192 },
			},
			instructions: 'Be helpful.',
		})
		const html = renderWithForm(definition, (form) =>
			createElement(ModelSection, {
				form,
				disabled: false,
				compact: false,
				options: baseOptions,
				byok: baseByok,
				advancedGroup,
			}),
		)
		expect(html).toContain('Qwen 32B does not support reasoning effort.')
		expect(html).toContain('Recommended: 4,096 tokens (range 64–4,096 tokens).')
		expect(html).toContain('Exceeds Qwen 32B&#x27;s max output (4,096 tokens).')
		expect(html).toContain('Reset defaults')
	})

	it('omits sampling Reset defaults when all sampling fields use provider defaults', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: smallModel.id },
			instructions: 'Be helpful.',
		})
		const html = renderWithForm(definition, (form) =>
			createElement(ModelSection, {
				form,
				disabled: false,
				compact: false,
				options: baseOptions,
				byok: baseByok,
				advancedGroup,
			}),
		)
		expect(html).not.toContain('Reset defaults')
	})

	it('renders standing instructions character and approximate token estimate', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: smallModel.id },
			instructions: 'Be helpful and concise.',
		})
		const html = renderWithForm(definition, (form) =>
			createElement(AgentSection, {
				form,
				disabled: false,
				compact: false,
			}),
		)
		expect(html).toContain('23 characters (~6 tokens)')
	})
})
