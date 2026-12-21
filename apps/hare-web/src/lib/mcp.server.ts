// Read-only MCP server at `/mcp`, generated from the @hare/core operations registry.
// Every tool call authorizes and validates through `invoke()` using the same principal
// resolution as `/api/v1` (Better Auth session cookie or OAuth bearer JWT).
import { env, waitUntil } from 'cloudflare:workers'
import {
	invoke,
	type Operation,
	type OperationDeps,
	OperationError,
	operations,
	type Principal,
} from '@hare/core'
import { createDb } from '@hare/data'
import { isSelfHosted, parseHareMode } from '@hare/kit'
import { McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import { z } from 'zod'
import { resolveApiPrincipal } from './api-principal.server'
import { isLaunched } from './auth'
import { getAuth } from './auth-guards'

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildMcpInputSchema(op: Operation) {
	const shape: Record<string, z.ZodTypeAny> =
		op.input instanceof z.ZodObject ? { ...op.input.shape } : {}
	if (op.permission.kind === 'org') {
		shape.orgId = z.string().min(1).describe('Organization ID')
	}
	return z.object(shape)
}

function unauthorizedChallenge(errorDescription?: string) {
	if (!errorDescription) return 'Bearer realm="hare"'
	const safe = errorDescription.replace(/["\\\r\n]/g, ' ').trim()
	return `Bearer realm="hare", error="invalid_token", error_description="${safe}"`
}

function unauthorizedResponse(message: string, invalidToken: boolean) {
	return Response.json(
		{ error: 'UNAUTHORIZED', message },
		{
			status: 401,
			headers: {
				'cache-control': 'no-store',
				'www-authenticate': unauthorizedChallenge(invalidToken ? message : undefined),
			},
		},
	)
}

export function createHareMcpServer(options: { deps: OperationDeps; principal: Principal }) {
	const { deps, principal } = options
	const server = new McpServer({ name: 'hare', version: '1.0.0' })

	for (const op of operations) {
		if (op.mutates) continue

		const isObjectInput = op.input instanceof z.ZodObject
		const inputSchema = buildMcpInputSchema(op)

		server.registerTool(
			op.name,
			{
				title: op.name,
				description: op.summary,
				inputSchema,
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			async (args: Record<string, unknown>) => {
				let orgId: string | undefined
				let rawInput: unknown = undefined

				if (op.permission.kind === 'org') {
					orgId = typeof args.orgId === 'string' ? args.orgId : undefined
					if (isObjectInput) {
						const { orgId: _ignored, ...rest } = args
						rawInput = rest
					}
				} else if (isObjectInput) {
					rawInput = args
				}

				try {
					const result = await invoke(op, deps, principal, rawInput, orgId)
					return {
						content: [{ type: 'text' as const, text: JSON.stringify(result) }],
						...(isPlainObject(result) ? { structuredContent: result } : {}),
					}
				} catch (error) {
					if (error instanceof OperationError) {
						return {
							isError: true,
							content: [{ type: 'text' as const, text: `${error.status}: ${error.message}` }],
						}
					}
					throw error
				}
			},
		)
	}

	return server
}

export async function handleMcpRequest(request: Request): Promise<Response> {
	const auth = getAuth()
	const db = createDb(env.DB)
	const mode = parseHareMode(env.HARE_MODE)
	const hareHost =
		(request.headers.get('host') ?? '').split(':')[0] || new URL(request.url).hostname

	let principal: Principal | null
	try {
		principal = await resolveApiPrincipal({ auth, db, request })
	} catch (error) {
		if (error instanceof OperationError) {
			if (error.httpStatus === 401) {
				return unauthorizedResponse(error.message, true)
			}
			return Response.json(
				{ error: error.status, message: error.message },
				{ status: error.httpStatus, headers: { 'cache-control': 'no-store' } },
			)
		}
		throw error
	}

	if (!principal) {
		return unauthorizedResponse('Sign in or send an access token as Authorization: Bearer.', false)
	}

	const deps: OperationDeps = {
		db,
		ai: env.AI,
		background: waitUntil,
		mode,
		hareHost,
		launched: isLaunched(env),
		signInConfig: {
			mode,
			githubConfigured: Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()),
			emailPasswordEnabled: isSelfHosted(env.HARE_MODE),
		},
	}

	const handler = createMcpHandler(() => createHareMcpServer({ deps, principal }), {
		route: '/mcp',
		corsOptions: false,
		// Origin checks for cookie sessions already ran in resolveApiPrincipal; bearer clients are non-browser.
		allowedOriginHostnames: '*',
	})

	const response = await handler.fetch(request)
	const headers = new Headers(response.headers)
	headers.set('cache-control', 'no-store')
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}
