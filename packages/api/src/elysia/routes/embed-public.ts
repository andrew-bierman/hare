/**
 * Embed Routes (Public)
 *
 * Public HTTP endpoints for embedded agent widgets.
 * No user authentication: the widget runs for anonymous site visitors, so chat is
 * guarded instead by the agent's domain allowlist (fails closed when the request has no
 * Origin/Referer), a per-visitor rate limit, the workspace credit balance (the agent owner
 * pays, as in authenticated chat), and no system tools for anonymous visitors.
 */

import { cors } from '@elysiajs/cors'
import {
	type AgentConfig,
	createAgentFromConfig,
	createMemoryStore,
	toAgentMessages,
} from '@hare/agent'
import { getErrorMessage } from '@hare/checks'
import { config } from '@hare/config'
import { agents, conversations, usage } from '@hare/db/schema'
import type { ModelMessage } from 'ai'
import { and, eq, isNull } from 'drizzle-orm'
import { Elysia, status } from 'elysia'
import { deductCredits, hasCredits } from '../../services/credits'
import { cfContext } from '../context'

const CHAT_HISTORY_LIMIT = 20

function isDomainAllowed(options: {
	allowedDomains: string[] | undefined
	origin: string | undefined
}): boolean {
	const { allowedDomains, origin } = options
	if (!allowedDomains || allowedDomains.length === 0) return true
	// Fail closed — an allowlist cannot be checked without an Origin or Referer
	if (!origin) return false

	try {
		const originHost = new URL(origin).hostname
		return allowedDomains.some((domain) => {
			if (domain.startsWith('*.')) {
				const baseDomain = domain.slice(2)
				return originHost === baseDomain || originHost.endsWith(`.${baseDomain}`)
			}
			return originHost === domain
		})
	} catch {
		// Fail closed — if origin can't be parsed, deny access when an allowlist is configured
		return false
	}
}

export const embedPublicRoutes = new Elysia({ prefix: '/embed', name: 'embed-public-routes' })
	.use(
		cors({
			origin: '*',
			methods: ['GET', 'POST', 'OPTIONS'],
			allowedHeaders: ['Content-Type'],
			maxAge: 86400,
		}),
	)
	.use(cfContext)

	// Get public agent info
	.get('/agents/:agentId', async ({ db, params, request }) => {
		const [agent] = await db.select().from(agents).where(eq(agents.id, params.agentId))
		if (!agent) return status(404, { error: 'Agent not found' })
		if (agent.status !== config.enums.agentStatus.DEPLOYED)
			return status(400, { error: 'Agent not available' })

		const agentConfig = agent.config as { allowedDomains?: string[] } | null
		const origin = request.headers.get('origin') || request.headers.get('referer')

		if (
			!isDomainAllowed({ allowedDomains: agentConfig?.allowedDomains, origin: origin ?? undefined })
		) {
			return status(403, { error: 'Domain not allowed' })
		}

		return { id: agent.id, name: agent.name, description: agent.description }
	})

	// Chat with agent via SSE streaming (Elysia generator pattern)
	.post('/agents/:agentId/chat', async ({ db, cfEnv, params, request }) => {
		let body: { message?: string; sessionId?: string | null }
		try {
			body = await request.json()
		} catch {
			return status(400, { error: 'Invalid JSON body' })
		}

		const { message, sessionId: existingSessionId } = body
		if (!message || typeof message !== 'string' || message.trim().length === 0) {
			return status(400, { error: 'Message is required' })
		}
		if (message.length > 10000) return status(400, { error: 'Message too long' })

		const [agent] = await db.select().from(agents).where(eq(agents.id, params.agentId))
		if (!agent) return status(404, { error: 'Agent not found' })
		if (agent.status !== config.enums.agentStatus.DEPLOYED)
			return status(400, { error: 'Agent not deployed' })

		const agentConfig = agent.config as { allowedDomains?: string[] } | null
		const origin = request.headers.get('origin') || request.headers.get('referer')
		if (
			!isDomainAllowed({ allowedDomains: agentConfig?.allowedDomains, origin: origin ?? undefined })
		) {
			return status(403, { error: 'Domain not allowed' })
		}
		if (!cfEnv.AI) return status(503, { error: 'AI service not available' })

		// Per-visitor rate limit (fail closed if the binding is missing)
		if (!cfEnv.RATE_LIMITER_CHAT?.limit) return status(503, { error: 'Chat unavailable' })
		const clientIp = request.headers.get('cf-connecting-ip') ?? 'unknown'
		const { success: withinLimit } = await cfEnv.RATE_LIMITER_CHAT.limit({
			key: `embed:${agent.id}:${clientIp}`,
		})
		if (!withinLimit) return status(429, { error: 'Too many requests' })

		// The agent's workspace pays for embed chat, same as authenticated chat
		const canProceed = await hasCredits({ db, workspaceId: agent.workspaceId })
		if (!canProceed) return status(402, { error: 'This agent is unavailable right now' })

		// A visitor may only continue an anonymous conversation that belongs to this agent
		if (existingSessionId) {
			if (typeof existingSessionId !== 'string') return status(400, { error: 'Invalid session' })
			const [conversation] = await db
				.select({ id: conversations.id })
				.from(conversations)
				.where(
					and(
						eq(conversations.id, existingSessionId),
						eq(conversations.agentId, agent.id),
						isNull(conversations.userId),
					),
				)
			if (!conversation) return status(404, { error: 'Session not found' })
		}

		// Build SSE stream using ReadableStream (same as original)
		const encoder = new TextEncoder()
		const stream = new ReadableStream({
			start: async (controller) => {
				const sendEvent = (data: Record<string, unknown>) => {
					controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
				}

				try {
					const memory = createMemoryStore(db, agent.workspaceId)
					const conversationId =
						existingSessionId ||
						(await memory.getOrCreateConversation({
							agentId: params.agentId,
							userId: null,
							title: `Widget chat with ${agent.name}`,
						}))

					const agentInstance = await createAgentFromConfig({
						agentConfig: agent as AgentConfig,
						db,
						env: cfEnv,
						userId: null,
						// Anonymous visitors never get system tools
						includeSystemTools: false,
					})

					const historyMessages = await memory.getMessages({
						conversationId,
						limit: CHAT_HISTORY_LIMIT,
					})
					const agentMessages: ModelMessage[] = toAgentMessages(historyMessages)
					agentMessages.push({ role: 'user', content: message.trim() })

					await memory.saveMessage({
						conversationId,
						role: 'user',
						content: message.trim(),
					})

					const startTime = Date.now()
					let fullResponse = ''
					const response = await agentInstance.stream(agentMessages)

					for await (const chunk of response.textStream) {
						fullResponse += chunk
						sendEvent({ type: 'text', content: chunk })
					}

					await memory.saveMessage({
						conversationId,
						role: 'assistant',
						content: fullResponse,
						metadata: { model: agent.model, agentId: params.agentId },
					})

					const latencyMs = Date.now() - startTime
					const tokenUsage = await response.usage
					const tokensIn = tokenUsage.inputTokens ?? 0
					const tokensOut = tokenUsage.outputTokens ?? 0

					await db.insert(usage).values({
						workspaceId: agent.workspaceId,
						agentId: params.agentId,
						userId: null,
						type: 'embed',
						inputTokens: tokensIn,
						outputTokens: tokensOut,
						totalTokens: tokensIn + tokensOut,
						metadata: { model: agent.model, duration: latencyMs },
					})

					if (tokensIn + tokensOut > 0) {
						await deductCredits({
							db,
							workspaceId: agent.workspaceId,
							amount: tokensIn + tokensOut,
						})
					}

					sendEvent({ type: 'done', sessionId: conversationId })
				} catch (err) {
					// biome-ignore lint/suspicious/noConsole: error reporting
					console.error('Embed chat error:', getErrorMessage(err))
					// Do not leak internal error details to anonymous visitors
					sendEvent({ type: 'error', message: 'Something went wrong' })
				} finally {
					controller.close()
				}
			},
		})

		return new Response(stream, {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				Connection: 'keep-alive',
			},
		})
	})
