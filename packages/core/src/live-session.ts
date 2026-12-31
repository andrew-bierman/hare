// Ephemeral live voice session & WebRTC SDP relay endpoint for web, native, and ESP32 hardware clients.
import { getOrgProviderKeyForRequest } from '@hare/data'
import { member } from '@hare/data/auth-schema'
import { connectInstanceName } from '@hare/data/connect'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import {
	AgentDefinitionV1,
	byokLiveApi,
	byokProviderLabel,
	byokProviderOf,
	cloudflareGatewayHeaders,
	VOICE_MODES,
} from '@hare/definition'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireKek } from './byok'
import { assertOrganizationScope, defineOperation, OperationError } from './operation'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const TRAILING_SLASH_RE = /\/+$/

export const CreateLiveSessionBody = z.object({
	/** WebRTC SDP offer (e.g. from ESP32 or browser WebRTC) for OpenAI Realtime SDP exchange. */
	sdp: z.string().min(1).optional(),
	/** Optional speaker/voice override; defaults to `definition.voice.live.speaker`. */
	voice: z.string().min(1).max(64).optional(),
	/** Optional live model override; defaults to `definition.voice.live.model`. */
	model: z.string().min(1).optional(),
})

export const CreateLiveSessionInput = CreateLiveSessionBody.extend({
	agentId: z.string().min(1),
})

export const CreateLiveSessionOutput = z.discriminatedUnion('transport', [
	z.object({
		transport: z.literal('webrtc'),
		provider: z.literal('openai'),
		model: z.string(),
		voice: z.string(),
		sdp: z.string(),
		mode: z.enum(VOICE_MODES),
	}),
	z.object({
		transport: z.literal('ephemeral'),
		provider: z.literal('openai'),
		model: z.string(),
		voice: z.string(),
		clientSecret: z.string(),
		expiresAt: z.number().nullable(),
		wsUrl: z.string(),
		mode: z.enum(VOICE_MODES),
	}),
	z.object({
		transport: z.literal('hare-websocket'),
		provider: z.enum(['openai', 'google']),
		model: z.string(),
		voice: z.string(),
		token: z.string(),
		expiresAt: z.number(),
		instance: z.string(),
		mode: z.enum(VOICE_MODES),
	}),
])

export type CreateLiveSessionResult = z.infer<typeof CreateLiveSessionOutput>

/**
 * Mints an ephemeral live session token / WebRTC SDP answer (or Hare WebSocket connect token for Gemini Live)
 * pre-configured with the agent's instructions, voice, and tools, using the organization's BYOK key on the server.
 */
export const createLiveSessionOp = defineOperation({
	name: 'createLiveSession',
	summary: 'Create an ephemeral live voice session or WebRTC SDP answer for an agent',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/agents/:agentId/live/session' },
	input: CreateLiveSessionInput,
	output: CreateLiveSessionOutput,
	run: async (ctx, input): Promise<CreateLiveSessionResult> => {
		const [row] = await ctx.db
			.select({
				organizationId: agents.organizationId,
				activeVersionId: agents.activeVersionId,
				voiceEnabled: orgBilling.voiceEnabled,
				memberRole: member.role,
				definition: agentVersions.definition,
			})
			.from(agents)
			.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
			.leftJoin(
				member,
				and(
					eq(member.organizationId, agents.organizationId),
					eq(member.userId, ctx.principal.user.id),
				),
			)
			.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
			.where(eq(agents.id, input.agentId))
			.limit(1)
		if (!row) throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
		if (
			ctx.principal.activeOrganizationId &&
			row.organizationId !== ctx.principal.activeOrganizationId
		) {
			throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
		}
		const organizationId = row.organizationId
		assertOrganizationScope(ctx.principal, organizationId)

		if (!row.memberRole) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')

		if (row.voiceEnabled === false) {
			throw new OperationError('FORBIDDEN', 'Voice is disabled for this organization.')
		}

		const def = AgentDefinitionV1.parse(row.definition ?? {})
		if (!def.voice.enabled) {
			throw new OperationError('FORBIDDEN', 'Voice is disabled for this agent.')
		}

		const modelId = input.model ?? def.voice.live.model
		const voice = input.voice ?? def.voice.live.speaker
		const provider = byokProviderOf(modelId)
		if (!provider) {
			throw new OperationError('BAD_REQUEST', `${modelId} is not a BYOK live voice model.`)
		}
		const api = byokLiveApi({ modelId })
		if (!api) {
			throw new OperationError('BAD_REQUEST', `${modelId} cannot be used for live voice.`)
		}
		const keyState = await getOrgProviderKeyForRequest(ctx.db, {
			organizationId,
			provider,
			kek: requireKek(ctx),
		})
		if (keyState.status !== 'ok') {
			const label = byokProviderLabel(provider)
			throw new OperationError(
				'BAD_REQUEST',
				keyState.status === 'missing'
					? `No ${label} API key is set for this organization.`
					: `The ${label} API key for this organization is ${keyState.status}.`,
			)
		}

		const liveApi = byokLiveApi({ modelId, baseUrl: keyState.baseUrl })
		if (!liveApi) {
			throw new OperationError('BAD_REQUEST', `${modelId} cannot be used for live voice.`)
		}

		const ttlMs = def.voice.live.ephemeral.ttlSeconds * 1_000
		// Only Realtime has a direct WebRTC path here; Gemini Live and GPT-Live go through Hare's relay.
		if (liveApi !== 'openai-realtime' || !def.voice.live.ephemeral.allowWebRtc) {
			if (input.sdp) {
				throw new OperationError(
					liveApi !== 'openai-realtime' ? 'BAD_REQUEST' : 'FORBIDDEN',
					liveApi !== 'openai-realtime'
						? 'WebRTC SDP exchange is only supported for OpenAI Realtime models. Use hare-websocket transport for Gemini Live and GPT-Live.'
						: 'Direct WebRTC / ephemeral sessions are disabled for this agent; connect via hare-websocket.',
				)
			}
			if (!ctx.signConnectToken) {
				throw new Error('signConnectToken dependency is not configured.')
			}
			const signed = await ctx.signConnectToken({
				userId: ctx.principal.user.id,
				organizationId,
				agentId: input.agentId,
				mode: ctx.mode,
			})
			return {
				transport: 'hare-websocket',
				provider: liveApi === 'google-live' ? 'google' : 'openai',
				model: modelId,
				voice,
				token: signed.token,
				expiresAt: Date.now() + ttlMs,
				instance: connectInstanceName(input.agentId, ctx.principal.user.id),
				mode: def.voice.mode,
			}
		}

		const vendorModel = modelId.slice(modelId.indexOf('/') + 1)
		const baseUrl = normalizeOpenAIBaseUrl(keyState.baseUrl)
		const baseInstructions = [def.instructions, def.voice.turnInstructions]
			.filter(Boolean)
			.join('\n\n')
		const instructions =
			def.voice.mode === 'dual'
				? [baseInstructions, def.voice.live.dual.delegationInstructions]
						.filter(Boolean)
						.join('\n\n')
				: baseInstructions
		const vad = def.voice.live.vad
		const turnDetection =
			vad.mode === 'disabled'
				? null
				: vad.mode === 'semantic_vad'
					? {
							type: 'semantic_vad',
							create_response: true,
							interrupt_response: vad.interruptOnSpeech,
						}
					: {
							type: 'server_vad',
							threshold: vad.threshold,
							silence_duration_ms: vad.silenceDurationMs,
							prefix_padding_ms: vad.prefixPaddingMs,
							create_response: true,
							interrupt_response: vad.interruptOnSpeech,
						}
		const sessionConfig = {
			type: 'realtime',
			model: vendorModel,
			...(instructions ? { instructions } : {}),
			audio: {
				...(def.voice.live.transcription.enabled
					? {
							input: {
								transcription: { model: def.voice.live.transcription.model },
								turn_detection: turnDetection,
							},
						}
					: { input: { turn_detection: turnDetection } }),
				output: { voice },
			},
		}
		const gwHeaders = cloudflareGatewayHeaders({
			baseUrl: keyState.baseUrl,
			gatewayToken: keyState.gatewayToken,
		})
		const headers: Record<string, string> = {
			...(keyState.apiKey ? { authorization: `Bearer ${keyState.apiKey}` } : {}),
			...gwHeaders,
		}
		const doFetch = ctx.liveFetch ?? fetch

		if (input.sdp) {
			const form = new FormData()
			form.set('sdp', input.sdp)
			form.set('session', JSON.stringify(sessionConfig))
			const res = await doFetch(`${baseUrl}/realtime/calls`, {
				method: 'POST',
				headers,
				body: form,
			})
			if (!res.ok) {
				throw new OperationError(
					'BAD_REQUEST',
					`OpenAI Realtime SDP exchange failed (HTTP ${res.status}).`,
				)
			}
			const answerSdp = await res.text()
			return {
				transport: 'webrtc',
				provider: 'openai',
				model: modelId,
				voice,
				sdp: answerSdp,
				mode: def.voice.mode,
			}
		}

		const res = await doFetch(`${baseUrl}/realtime/client_secrets`, {
			method: 'POST',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify({ session: sessionConfig }),
		})
		if (!res.ok) {
			throw new OperationError(
				'BAD_REQUEST',
				`OpenAI Realtime client secret creation failed (HTTP ${res.status}).`,
			)
		}
		const payload = (await res.json()) as {
			value?: unknown
			expires_at?: unknown
			client_secret?: { value?: unknown; expires_at?: unknown }
		}
		const clientSecret =
			typeof payload.value === 'string'
				? payload.value
				: typeof payload.client_secret?.value === 'string'
					? payload.client_secret.value
					: null
		if (!clientSecret) {
			throw new OperationError('BAD_REQUEST', 'OpenAI Realtime returned no client secret.')
		}
		const expiresAt =
			typeof payload.expires_at === 'number'
				? payload.expires_at
				: typeof payload.client_secret?.expires_at === 'number'
					? payload.client_secret.expires_at
					: null
		// `normalizeOpenAIBaseUrl` guarantees an `https://` origin prefix.
		const wsBase = `wss:${baseUrl.slice(6)}`
		return {
			transport: 'ephemeral',
			provider: 'openai',
			model: modelId,
			voice,
			clientSecret,
			expiresAt,
			wsUrl: `${wsBase}/realtime?model=${encodeURIComponent(vendorModel)}`,
			mode: def.voice.mode,
		}
	},
})

function normalizeOpenAIBaseUrl(baseUrl: string | null | undefined): string {
	const raw = baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL
	const url = new URL(raw)
	if (url.protocol !== 'https:') {
		throw new OperationError('BAD_REQUEST', 'Provider base URL must use https://.')
	}
	const trimmed = url.pathname.replace(TRAILING_SLASH_RE, '')
	const path = trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`
	return `https://${url.host}${path}`
}
