import { parseDefinition } from '@hare/definition'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BlocksSection } from '../src/components/agent-settings/context-sections'
import { McpSection } from '../src/components/agent-settings/mcp-section'
import {
	type RenderAdvancedGroup,
	type SettingsForm,
	useSettingsForm,
} from '../src/components/agent-settings/settings-form'
import { VoiceSection } from '../src/components/agent-settings/voice-section'
import { AdvancedGroup } from '../src/components/settings-groups'

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
}

const base = parseDefinition(minimal)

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
	definition: typeof base
	render: (form: SettingsForm) => ReactElement
}) {
	const form = useSettingsForm({
		definition,
		save: async () => {},
		onInvalid: () => {},
	})
	return render(form)
}

function renderWithForm(definition: typeof base, render: (form: SettingsForm) => ReactElement) {
	const client = new QueryClient()
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(FormHarness, { definition, render }),
		),
	)
}

describe('agent settings effective value controls', () => {
	it('renders the context blocks editor with the effective block counts', () => {
		const definition = parseDefinition({
			...base,
			blocks: [
				{ label: 'notes', description: 'Running notes', writable: true },
				{ label: 'reference', description: 'Reference material', writable: false },
			],
		})
		const html = renderWithForm(definition, (form) =>
			createElement(BlocksSection, { form, disabled: false, compact: false }),
		)

		expect(html).toContain('Context blocks')
		expect(html).toContain('Block 1')
		expect(html).toContain('Block 2')
		expect(html).toContain('Max tokens')
		expect(html).toContain('Add block')
		expect(html).toContain('Effective: 2 custom context blocks (1 writable, 1 read-only).')
	})

	it('renders the voice key terms editor with its effective count', () => {
		const definition = parseDefinition({
			...base,
			voice: { ...base.voice, keyterms: ['Hare', 'Nova-3'] },
		})
		const html = renderWithForm(definition, (form) =>
			createElement(VoiceSection, {
				form,
				disabled: false,
				compact: false,
				options: {
					chat: [],
					tts: [],
					stt: [],
					byok: { chat: [], tts: [], stt: [], live: [] },
				},
				byok: {
					orgId: 'org-1',
					activeProviders: new Set<string>(),
					unifiedGateways: new Set<string>(),
				},
				advancedGroup,
			}),
		)

		expect(html).toContain('Key terms')
		expect(html).toContain('value="Hare"')
		expect(html).toContain('value="Nova-3"')
		expect(html).toContain('Add key term')
		expect(html).toContain('Effective: 2 key terms sent to speech recognition.')
	})

	it('renders the MCP connect timeout in seconds with its effective milliseconds and seconds', () => {
		for (const [connectTimeoutMs, expected] of [
			[12_000, 'Effective: 12000 ms — turns wait up to 12 s for MCP servers to connect'],
			[0, 'Effective: 0 ms — turns start without waiting for MCP servers'],
		] as const) {
			const definition = parseDefinition({
				...base,
				mcp: { ...base.mcp, connectTimeoutMs },
			})
			const html = renderWithForm(definition, (form) =>
				createElement(McpSection, {
					form,
					disabled: false,
					agent: { id: 'agent-1', name: 'A', versionNumber: 1 },
					definition,
					userId: 'user-1',
					orgId: 'org-1',
					canEdit: true,
					advancedGroup,
				}),
			)

			expect(html).toContain('Connect timeout (seconds)')
			expect(html).toContain(`value="${connectTimeoutMs / 1_000}"`)
			expect(html).toContain(expected)
		}
	})
})
