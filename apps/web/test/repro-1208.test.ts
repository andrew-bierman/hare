import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { modelCatalog } from '@hare/data/schema'
import { createMcpHandler } from 'agents/mcp/server'
import { fromJsonSchema, type JsonSchemaType } from '@modelcontextprotocol/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { createHareMcpServer } from '../src/lib/mcp.server'
import { auth, signUp } from './helpers'
import { requireMember } from '../src/lib/auth-guards'
import { invoke, operations, type OperationDeps, type Principal } from '@hare/core'
import { getHareOpenApiSpec } from '@hare/core'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const CHAT_MODEL = '@cf/test/schema-chat'
const TTS_MODEL = '@cf/test/schema-tts'
const STT_MODEL = '@cf/test/schema-stt'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const fetchedAt = new Date()
	await db
		.insert(modelCatalog)
		.values([
			{
				id: CHAT_MODEL,
				kind: 'chat',
				source: 'workers-ai',
				label: 'Schema Chat',
				price: { input: 100_000, cachedInput: 10_000, output: 300_000 },
				contextWindow: 128_000,
				functionCalling: true,
				efforts: ['none', 'low', 'high'],
				fetchedAt,
			},
			{
				id: TTS_MODEL,
				kind: 'tts',
				source: 'workers-ai',
				label: 'Schema TTS',
				price: { 'per 1k characters': 15_000 },
				voices: ['asteria', 'luna'],
				fetchedAt,
			},
			{
				id: STT_MODEL,
				kind: 'stt',
				source: 'workers-ai',
				label: 'Schema STT',
				price: { 'per audio minute': 7_700 },
				fetchedAt,
			},
		])
		.onConflictDoNothing()
})

describe('repro 1208', () => {
	it('getAgentDefinition/getAgentSettings through MCP server validate', async () => {
		const { user, headers } = await signUp('repro-1208@example.com')
		const { organizationId } = await requireMember({ auth, headers })
		const principal: Principal = {
			user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
			activeOrganizationId: organizationId,
			isPlatformAdmin: () => Promise.resolve(true),
		}
		const deps: OperationDeps = {
			sendLinkMail: async () => {},
			emailSignIn: {
				status: async () => ({
					enabled: true,
					switchOn: true,
					available: true,
					canSwitch: true,
					linkMinutes: 10,
				}),
				setSwitch: async () => {},
			},
			db,
			mode: 'hosted',
			launched: true,
			hareHosts: [],
			webhookBaseUrl: BASE,
			webhookKek: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
			byokKek: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
			fetch: () => Promise.resolve(new Response('{"data":[]}')),
			getOpenApiSpec: getHareOpenApiSpec,
			vapidPublicKey:
				'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
			signInConfig: {
				mode: 'hosted',
				githubConfigured: true,
				appleConfigured: false,
				emailPasswordEnabled: false,
			},
			signConnectToken: ({ agentId }) =>
				Promise.resolve({ token: 't', agent: 'hare-chat' as const, name: `hare.${agentId}` }),
			runAgent: () =>
				Promise.resolve({
					requestId: 'r',
					status: 'completed',
					text: 'hi',
					output: null,
					model: CHAT_MODEL,
					answeredBy: CHAT_MODEL,
					fallback: false,
					costMicroUsd: 1,
				}),
			files: {
				upload: () =>
					Promise.resolve({
						id: 'f',
						filename: 'n',
						mediaType: 'text/plain',
						size: 1,
						url: '',
						workspacePath: '',
						createdAt: '2026-12-27T00:00:00.000Z',
					}),
				download: () => Promise.resolve(null),
				list: () => Promise.resolve([]),
				delete: () => Promise.resolve({ deleted: true, id: 'f' }),
			},
			readMcpConnections: () =>
				Promise.resolve({ servers: [] }) as unknown as ReturnType<
					NonNullable<OperationDeps['readMcpConnections']>
				>,
			workflows: {
				start: () => Promise.resolve({} as never),
				list: () => Promise.resolve([]),
				get: () => Promise.resolve({} as never),
				cancel: () => Promise.resolve({} as never),
				decideApproval: () => Promise.resolve({} as never),
			},
		}
		const op = (name: string) => {
			const found = operations.find((c) => c.name === name)
			if (!found) throw new Error(name)
			return found
		}
		const created: any = await invoke(
			op('createAgent'),
			deps,
			principal,
			{ templateId: 'assistant', name: 'Repro', modelId: CHAT_MODEL, timezone: 'America/New_York' },
			organizationId,
		)
		const agentId = created.id
		// Save a rich definition, like the settings UI would.
		const current: any = await invoke(
			op('getAgentDefinition'),
			deps,
			principal,
			{ agentId },
			organizationId,
		)
		await invoke(
			op('saveAgentVersion'),
			deps,
			principal,
			{
				agentId,
				definition: {
					...current.definition,
					model: { ...current.definition.model, fallbackId: CHAT_MODEL },
					voice: {
						...current.definition.voice,
						enabled: true,
						mode: 'pipeline',
						live: {
							model: '@cf/test/live',
							speaker: 'Kore',
							vad: {
								mode: 'server_vad',
								threshold: 0.5,
								silenceDurationMs: 500,
								prefixPaddingMs: 300,
								interruptOnSpeech: true,
							},
							transcription: { enabled: true, model: 'gpt-4o-transcribe' },
							dual: { delegationInstructions: 'Delegate.', thinkTimeoutMs: 30000 },
							ephemeral: { allowWebRtc: true, ttlSeconds: 300 },
						},
						stt: { model: STT_MODEL },
						tts: { model: TTS_MODEL, speaker: 'luna' },
					},
					workflows: [
						{ name: 'flow', steps: [{ id: 'draft', type: 'agent', prompt: 'Draft it.' }] },
					],
				},
			},
			organizationId,
		)

		const handler = createMcpHandler(() => createHareMcpServer({ deps, principal }), {
			route: '/mcp',
			corsOptions: false,
		})
		const rpc = async (method: string, params?: Record<string, unknown>) => {
			const res = await handler.fetch(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream',
					},
					body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
				}),
			)
			const text = await res.text()
			const line = text.split('\n').find((l) => l.startsWith('data: '))
			return JSON.parse(line ? line.slice(6) : text) as any
		}
		const listed = await rpc('tools/list')
		for (const name of ['getAgentDefinition', 'getAgentSettings']) {
			const tool = listed.result.tools.find((t: any) => t.name === name)
			expect(tool, name).toBeDefined()
			const called = await rpc('tools/call', {
				name,
				arguments: { orgId: organizationId, agentId },
			})
			expect(called.result.isError, `${name} error: ${JSON.stringify(called.result)}`).toBeFalsy()
			const validator = fromJsonSchema(tool.outputSchema as JsonSchemaType)
			const res = await validator['~standard'].validate(called.result.structuredContent)
			expect(res.issues, `${name} issues: ${JSON.stringify(res.issues)}`).toBeUndefined()
		}
	})
})
