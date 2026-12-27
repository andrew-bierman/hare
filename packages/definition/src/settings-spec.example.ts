import { parseDefinition } from './schema'
import { buildSettingsSpec, type CatalogModel } from './settings-spec'

/**
 * A fixed definition and catalog for the settings spec's tests and its committed example
 * (`schema/settings-spec.example.json`), which the SwiftUI app's tests render.
 */
export const defaultDefinition = parseDefinition({
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
})

export const fakeCatalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] } = {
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

export const sent = { model: 'low', fallback: 'provider-default' }

export const fakeOrgAgents = [
	{ id: 'agent_b', name: 'Researcher' },
	{ id: 'agent_c', name: 'Notes' },
]

/** The `/api/v1` settings-spec response for the example: what `bun run schema` writes. */
export function settingsSpecExample() {
	return {
		agent: { id: 'agent_a', name: 'A', versionNumber: 1 },
		canEdit: true,
		spec: buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgAgents: fakeOrgAgents,
			orgTimezone: 'America/New_York',
		}),
	}
}
