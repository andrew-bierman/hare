import {
	DEFAULT_CHAT_MODEL_ID,
	DEFAULT_FALLBACK_CHAT_MODEL_ID,
	DEFAULT_STT_MODEL_ID,
	DEFAULT_TTS_MODEL_ID,
	labelFor,
	ttsSpeakers,
} from '@hare/kit/browser'
import type { CatalogModel } from './api-v1'
import { byokModels } from './byok-models'
import { parseDefinition } from './schema'
import { buildSettingsSpec } from './settings-spec'

/**
 * A fixed definition and catalog for the settings spec's tests and its committed example
 * (`schema/settings-spec.example.json`), which the SwiftUI app's tests render. The model and voice ids come
 * from `@hare/kit`'s catalog; the prices and labels are the fixture's own.
 */
export const defaultDefinition = parseDefinition({
	name: 'A',
	model: { id: DEFAULT_CHAT_MODEL_ID, fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID },
	instructions: 'Be helpful.',
})

export const fakeCatalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] } = {
	chat: [
		{
			id: DEFAULT_CHAT_MODEL_ID,
			label: 'Gemma 4 26B',
			price: { input: 500_000, output: 1_200_000 },
			contextWindow: 128_000,
			efforts: ['low', 'medium', 'high'],
			voices: [],
			deprecationDate: null,
		},
		{
			id: DEFAULT_FALLBACK_CHAT_MODEL_ID,
			label: labelFor(DEFAULT_FALLBACK_CHAT_MODEL_ID),
			price: { input: 2_000_000, output: 6_000_000, cachedInput: 250_000 },
			contextWindow: 200_000,
			efforts: ['low', 'high'],
			voices: [],
			deprecationDate: null,
		},
	],
	tts: [
		{
			id: DEFAULT_TTS_MODEL_ID,
			label: labelFor(DEFAULT_TTS_MODEL_ID),
			price: { '1k characters': 15_000 },
			contextWindow: null,
			efforts: [],
			voices: [...ttsSpeakers(DEFAULT_TTS_MODEL_ID).slice(0, 2)],
			deprecationDate: null,
		},
	],
	stt: [
		{
			id: DEFAULT_STT_MODEL_ID,
			label: labelFor(DEFAULT_STT_MODEL_ID),
			price: { 'per minute': 4_300 },
			contextWindow: null,
			efforts: [],
			voices: [],
			deprecationDate: null,
		},
	],
}

export const sent = { model: 'low', fallback: 'low' }

/** The organization's billing time zone, as the settings spec reads it. */
export const orgTimezone = 'UTC'

/** Chat models as a vendor lists them live, under made-up ids: no real one is ever built in. */
const byokModelsExample = byokModels({
	activeProviders: new Set(),
	listed: new Map([['openai', { chat: [{ id: 'openai/listed-chat', label: 'listed-chat' }] }]]),
})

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
			orgTimezone,
			byokModels: byokModelsExample,
		}),
	}
}
