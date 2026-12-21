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
import { getOAuthProtectedResourceMetadataUrl, McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import { z } from 'zod'
import { resolveApiPrincipal } from './api-principal.server'
import { isLaunched, NATIVE_CLIENT } from './auth'
import { getAuth } from './auth-guards'

const MCP_ROUTE = '/mcp'
// Advertise scopes currently configured on the authorization server (excluding offline_access).
const MCP_AUTH_SCOPES = NATIVE_CLIENT.scopes.filter((scope) => scope !== 'offline_access')

function configuredBaseOrigin(): string | null {
	const raw = env.BETTER_AUTH_URL?.trim()
	if (!raw) return null
	try {
		return new URL(raw).origin
	} catch {
		return null
	}
}

function allowedMcpOrigins(): string[] {
	const base = configuredBaseOrigin()
	return base ? [base] : []
}

function jsonRpcErrorResponse(options: {
	httpStatus: number
	code: number
	message: string
	data?: unknown
	headers?: HeadersInit
}) {
	return Response.json(
		{
			jsonrpc: '2.0',
			error: {
				code: options.code,
				message: options.message,
				...(options.data !== undefined ? { data: options.data } : {}),
			},
			id: null,
		},
		{
			status: options.httpStatus,
			headers: { 'cache-control': 'no-store', ...options.headers },
		},
	)
}

function validateMcpOrigin(request: Request, allowedOrigins: string[]): Response | null {
	const originHeader = request.headers.get('origin')
	if (originHeader === null) return null

	let origin: string
	try {
		origin = new URL(originHeader).origin
	} catch {
		return jsonRpcErrorResponse({
			httpStatus: 403,
			code: -32000,
			message: 'Invalid Origin header.',
		})
	}

	if (origin === 'null' || !allowedOrigins.includes(origin)) {
		return jsonRpcErrorResponse({
			httpStatus: 403,
			code: -32000,
			message: 'Invalid Origin.',
		})
	}

	return null
}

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

function safeHeaderValue(value: string) {
	return value.replace(/["\\\r\n]/g, ' ').trim()
}

function protectedResourceMetadataUrl(request: Request): string {
	const base = configuredBaseOrigin()
	const resourceUrl = new URL(MCP_ROUTE, base ?? request.url)
	return getOAuthProtectedResourceMetadataUrl(resourceUrl)
}

function unauthorizedChallenge(options: {
	resourceMetadataUrl: string
	errorDescription?: string
}) {
	const parts = ['realm="hare"']
	if (options.errorDescription) {
		parts.push('error="invalid_token"')
		parts.push(`error_description="${safeHeaderValue(options.errorDescription)}"`)
	}
	if (MCP_AUTH_SCOPES.length > 0) {
		parts.push(`scope="${safeHeaderValue(MCP_AUTH_SCOPES.join(' '))}"`)
	}
	parts.push(`resource_metadata="${safeHeaderValue(options.resourceMetadataUrl)}"`)
	return `Bearer ${parts.join(', ')}`
}

function unauthorizedResponse(options: {
	request: Request
	message: string
	invalidToken: boolean
}) {
	return Response.json(
		{
			error: options.invalidToken ? 'invalid_token' : 'UNAUTHORIZED',
			message: options.message,
		},
		{
			status: 401,
			headers: {
				'cache-control': 'no-store',
				'www-authenticate': unauthorizedChallenge({
					resourceMetadataUrl: protectedResourceMetadataUrl(options.request),
					errorDescription: options.invalidToken ? options.message : undefined,
				}),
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
					title: op.name,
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
	const allowedOrigins = allowedMcpOrigins()
	const originRejection = validateMcpOrigin(request, allowedOrigins)
	if (originRejection) return originRejection

	const auth = getAuth()
	const db = createDb(env.DB)
	const mode = parseHareMode(env.HARE_MODE)
	const hareHosts = [env.BETTER_AUTH_URL, env.HARE_AGENTS_ORIGIN].filter((v): v is string =>
		Boolean(v?.trim()),
	)

	let principal: Principal | null
	try {
		principal = await resolveApiPrincipal({ auth, db, request })
	} catch (error) {
		if (error instanceof OperationError) {
			if (error.httpStatus === 401) {
				return unauthorizedResponse({ request, message: error.message, invalidToken: true })
			}
			return jsonRpcErrorResponse({
				httpStatus: error.httpStatus,
				code: -32000,
				message: error.message,
				data: { status: error.status },
			})
		}
		throw error
	}

	if (!principal) {
		return unauthorizedResponse({
			request,
			message: 'Sign in or send an access token as Authorization: Bearer.',
			invalidToken: false,
		})
	}

	const deps: OperationDeps = {
		db,
		ai: env.AI,
		background: waitUntil,
		mode,
		hareHosts,
		webhookBaseUrl: env.BETTER_AUTH_URL,
		launched: isLaunched(env),
		signInConfig: {
			mode,
			githubConfigured: Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()),
			emailPasswordEnabled: isSelfHosted(env.HARE_MODE),
		},
	}

	const allowedOriginHostnames = allowedOrigins.map((origin) => new URL(origin).hostname)
	const handler = createMcpHandler(() => createHareMcpServer({ deps, principal }), {
		route: MCP_ROUTE,
		corsOptions: false,
		allowedOriginHostnames,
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
