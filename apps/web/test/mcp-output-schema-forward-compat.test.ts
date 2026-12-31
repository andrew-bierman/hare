import { AgentDefinitionV1 } from '@hare/definition'
import { operations } from '@hare/core'
import { fromJsonSchema, type JsonSchemaType } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { mcpOutputSchemaFor, withCachedJsonSchema } from '../src/lib/mcp.server'

/** A definition with every section populated, as a member saving through the settings UI produces. */
const FULL_DEFINITION: Record<string, unknown> = {
	name: 'T',
	instructions: 'hi',
	model: {
		id: '@cf/test/chat',
		sampling: { temperature: 0.5 },
		providerOptions: { anthropic: { thinkingBudgetTokens: 1024 } },
	},
	loop: { maxSteps: 5 },
	session: { trigger: 'estimate' },
	subAgents: {
		agents: [{ agentId: 'o', milestones: { names: ['a'], mode: 'narrate' } }],
		workers: [
			{
				name: 'w',
				templateId: 'worker',
				description: 'd',
				modelId: '@cf/test/chat',
				maxConcurrent: 2,
			},
		],
	},
	voice: {
		enabled: true,
		mode: 'live',
		live: {
			model: '@cf/test/live',
			speaker: 'Kore',
			vad: {
				mode: 'semantic_vad',
				threshold: 0.7,
				silenceDurationMs: 800,
				prefixPaddingMs: 100,
				interruptOnSpeech: true,
			},
			transcription: { enabled: false, model: 'gpt-4o-transcribe' },
			dual: { delegationInstructions: 'x', thinkTimeoutMs: 45_000 },
			ephemeral: { allowWebRtc: false, ttlSeconds: 600 },
		},
		stt: { model: '@cf/test/stt' },
		tts: { model: '@cf/test/tts', speaker: 'asteria' },
		keyterms: ['hare'],
		minTranscriptChars: 5,
		plainSpeech: false,
		replySpeech: 'reply',
		turnInstructions: 'Speak.',
	},
	workflows: [
		{
			name: 'flow',
			steps: [
				{
					id: 'draft',
					type: 'agent',
					prompt: 'Draft it.',
					needs: [],
					join: 'all',
					retries: 2,
					timeoutMinutes: 10,
					onError: 'fail',
				},
			],
		},
	],
	responseSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
	tracing: { enabled: true, endpoint: 'https://otel.example.com/v1/traces', content: false },
}

function advertisedOutputSchema(name: string): Record<string, unknown> {
	const op = operations.find((candidate) => candidate.name === name)
	if (!op) throw new Error(`No operation named "${name}" in the registry.`)
	const output = mcpOutputSchemaFor(op)
	if (!output) throw new Error(`Operation "${name}" has no output schema.`)
	const wrapped = withCachedJsonSchema(output)
	return wrapped['~standard'].jsonSchema.output({ target: 'draft-2020-12' }) as Record<
		string,
		unknown
	>
}

function hasClosedObject(schema: unknown): boolean {
	if (Array.isArray(schema)) return schema.some(hasClosedObject)
	if (schema && typeof schema === 'object') {
		if ((schema as Record<string, unknown>).additionalProperties === false) return true
		return Object.values(schema).some(hasClosedObject)
	}
	return false
}

describe('MCP output schemas tolerate fields added after a client cached tools/list', () => {
	it.each(['getAgentDefinition', 'getAgentSettings', 'getAgentSettingsSpec'])(
		'%s advertises no additionalProperties: false',
		(name) => {
			expect(hasClosedObject(advertisedOutputSchema(name))).toBe(false)
		},
	)

	it('a definition carrying a field a stale cached schema predates still validates', async () => {
		const definition = AgentDefinitionV1.parse(FULL_DEFINITION)
		const schema = advertisedOutputSchema('getAgentDefinition')
		// Simulate a client that cached tools/list before `tools.selfSettings` existed (#1218):
		// drop the property from its copy of the schema, keep the rest.
		const stale = structuredClone(schema) as {
			properties: {
				definition: { properties: { tools: { properties: Record<string, unknown> } } }
			}
		}
		delete stale.properties.definition.properties.tools.properties.selfSettings
		const validator = fromJsonSchema(stale as unknown as JsonSchemaType)
		const result = await validator['~standard'].validate({
			agent: { id: 'agent_1', name: 'T', versionNumber: 1 },
			canEdit: true,
			definition,
			sent: { model: 'provider-default', fallback: 'provider-default' },
		})
		expect(result.issues).toBeUndefined()
	})
})
