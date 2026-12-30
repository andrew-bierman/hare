import { z } from 'zod'
import { API_V1_SCHEMAS } from './api-v1'
import { AgentDefinitionV1 } from './schema'
import { hareSettingsResponse } from './settings-response'

function memoize<T>(build: () => T): () => T {
	let cached: T | undefined
	return () => {
		cached ??= build()
		return cached
	}
}

const agentInputSchema = memoize(() =>
	z.toJSONSchema(AgentDefinitionV1, { io: 'input', target: 'draft-2020-12' }),
)
const agentOutputSchema = memoize(() =>
	z.toJSONSchema(AgentDefinitionV1, { io: 'output', target: 'draft-2020-12' }),
)
const settingsResponseSchema = memoize(() =>
	z.toJSONSchema(hareSettingsResponse, { io: 'output', target: 'draft-2020-12' }),
)
const apiV1Schema = memoize(() =>
	z.toJSONSchema(z.object(API_V1_SCHEMAS), { io: 'output', target: 'draft-2020-12' }),
)

/**
 * JSON Schema (draft 2020-12) for native clients. `output` is a stored definition as hare serves it (every
 * field present); `input` is what hare accepts on save (defaulted fields optional). Refinements that JSON Schema
 * can't express (compaction ordering, time zone validity) are enforced on save.
 */
export function agentDefinitionJsonSchema(io: 'input' | 'output' = 'output') {
	return io === 'input' ? agentInputSchema() : agentOutputSchema()
}

/** `getSettings`'s response (`hareSettingsResponse`) as JSON Schema, as hare-agents serves it. */
export function hareSettingsResponseJsonSchema() {
	return settingsResponseSchema()
}

/** The `/api/v1` response bodies as one JSON Schema, one property per response. */
export function apiV1JsonSchema() {
	return apiV1Schema()
}

/** Every published schema, by the file name it is committed and served under. */
export const PUBLISHED_SCHEMAS = {
	'agent-definition.v1.schema.json': () => agentDefinitionJsonSchema('output'),
	'agent-definition.v1.input.schema.json': () => agentDefinitionJsonSchema('input'),
	'hare-settings-response.schema.json': hareSettingsResponseJsonSchema,
	'api-v1.schema.json': apiV1JsonSchema,
} as const
