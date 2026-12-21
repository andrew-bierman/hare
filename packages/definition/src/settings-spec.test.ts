import { describe, expect, it } from 'vitest'
import { buildSettingsSpec, type CatalogModel, parseDefinition } from './index'

const defaultDefinition = parseDefinition({
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
})

const fakeCatalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] } = {
	chat: [
		{
			id: '@cf/google/gemma-4-26b-a4b-it',
			label: 'Gemma 4 26B',
			price: { input: 500_000, output: 1_200_000 },
			contextWindow: 128_000,
			efforts: ['low', 'medium', 'high'],
			voices: [],
			deprecationDate: null,
		},
		{
			id: '@cf/openai/gpt-oss-120b',
			label: 'GPT-OSS 120B',
			price: { input: 2_000_000, output: 6_000_000, cachedInput: 250_000 },
			contextWindow: 200_000,
			efforts: ['low', 'high'],
			voices: [],
			deprecationDate: null,
		},
	],
	tts: [
		{
			id: '@cf/deepgram/aura-1',
			label: 'Aura 1',
			price: { '1k characters': 15_000 },
			contextWindow: null,
			efforts: [],
			voices: ['asteria', 'luna'],
			deprecationDate: null,
		},
	],
	stt: [
		{
			id: '@cf/deepgram/flux',
			label: 'Flux',
			price: { 'per minute': 4_300 },
			contextWindow: null,
			efforts: [],
			voices: [],
			deprecationDate: null,
		},
	],
}

const sent = { model: 'low', fallback: 'provider-default' }

describe('buildSettingsSpec', () => {
	it('builds a valid flat json-render spec with 5 pages in order', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
		})

		expect(spec.root).toBe('settings')
		const root = spec.elements[spec.root]
		expect(root?.type).toBe('Form')
		expect(root?.props).toMatchObject({ title: 'Settings', canEdit: true })
		expect((root?.props.pages as { title: string }[]).map((p) => p.title)).toEqual([
			'Model',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
		])

		// Every child id referenced anywhere in the spec exists.
		for (const element of Object.values(spec.elements)) {
			for (const childId of element.children ?? []) {
				expect(spec.elements[childId]).toBeDefined()
			}
		}

		expect(root?.children).toEqual([
			'page-model',
			'page-chat',
			'page-tools',
			'page-voice',
			'page-mcp',
		])
		expect(root?.children?.map((id) => spec.elements[id]?.props.title)).toEqual([
			'Model',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
		])

		expect(spec.elements['tools.webSearch']).toMatchObject({
			type: 'Toggle',
			props: {
				value: { $bindState: '/definition/tools/webSearch' },
				disabled: false,
			},
		})

		const concurrency = spec.elements['loop.messageConcurrency']
		expect(concurrency?.type).toBe('Picker')
		const concurrencyOptions = concurrency?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(concurrencyOptions).toHaveLength(4)
		expect(concurrencyOptions.find((o) => o.value === 'queue')?.label).toBe(
			'Queue: answer each in turn',
		)

		expect(spec.elements['model.requestTimeoutMs']).toMatchObject({
			type: 'Stepper',
			props: { scale: 1000, step: 5, integer: true },
		})

		const mcpServers = spec.elements['mcp.servers']
		expect(mcpServers?.type).toBe('ListEditor')
		const itemFields = mcpServers?.props.itemFields as Array<{ key: string; kind: string }>
		expect(itemFields.map((f) => f.key)).toContain('name')
		expect(itemFields.map((f) => f.key)).toContain('url')
	})

	it('appends a "(not offered)" option when a saved model id is missing from the catalog', () => {
		const def = parseDefinition({
			name: 'A',
			model: { id: '@cf/legacy/old-model' },
			instructions: 'Be helpful.',
		})
		const spec = buildSettingsSpec({
			definition: def,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
		})
		const options = spec.elements['model.id']?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(options.at(-1)).toEqual({
			value: '@cf/legacy/old-model',
			label: '@cf/legacy/old-model (not offered)',
			detail: null,
		})
	})

	it('adds a Notice as the first root child and disables fields when canEdit is false', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: false,
			sent,
			catalog: fakeCatalog,
		})
		const firstChildId = spec.elements.settings?.children?.[0]
		expect(firstChildId).toBeDefined()
		expect(spec.elements[firstChildId as string]).toEqual({
			type: 'Notice',
			props: {
				text: 'Only owners and admins can change these settings.',
				tone: 'info',
			},
		})
		expect(spec.elements['tools.webSearch']?.props.disabled).toBe(true)
		expect(spec.elements['model.id']?.props.disabled).toBe(true)
		expect(spec.elements.name?.props.disabled).toBe(true)
	})

	it('matches the settings spec snapshot', async () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
		})
		expect(spec).toMatchSnapshot()
		// The same spec as a file: the SwiftUI app's tests render it (HareKit SettingsSpecTests).
		await expect(
			`${JSON.stringify({ agent: { id: 'agent_a', name: 'A', versionNumber: 1 }, canEdit: true, spec }, null, '\t')}\n`,
		).toMatchFileSnapshot('../schema/settings-spec.example.json')
	})
})
