// MCP server at `/mcp`, generated from the @hare/core operations registry.
// Uses OAuth 2.1 bearer JWTs bound to `resource = <baseURL>/mcp` (RFC 8707) with scope gating
// (`hare:read`, `hare:write`, `hare:admin`) and live client/consent revocation checks.
// Every tool call also authorizes and validates through `@hare/core`'s `invoke()`.
import { env } from 'cloudflare:workers'
import {
	invoke,
	isMcpExcludedOperation,
	MCP_SCOPES,
	mcpAnnotationsForOperation,
	mcpScopeForOperation,
	type McpScope,
	type Operation,
	type OperationDeps,
	OperationError,
	operations,
	type Principal,
} from '@hare/core'
import { createDb, type Db, lookingForDeletion } from '@hare/data'
import { oauthClient, oauthConsent, user } from '@hare/data/auth-schema'
import { accountDeletions } from '@hare/data/schema'
import { ACCOUNT_CLOSING_MESSAGE, enforceRateLimit, type RateLimitEnv } from '@hare/kit'
import {
	getOAuthProtectedResourceMetadataUrl,
	McpServer,
	type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { type Auth, mcpAudience } from './auth'
import { getAuth } from './auth-guards'
import { verifyHareJwt } from './jwks.server'
import { buildOperationDeps } from './operation-deps.server'

const MCP_ROUTE = '/mcp'
const SAFE_METHODS = new Set(['GET', 'HEAD'])

const MCP_TOOL_SCOPES = new Map<string, McpScope>(
	operations
		.filter((op) => !isMcpExcludedOperation(op))
		.map((op) => [op.name, mcpScopeForOperation(op)]),
)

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

function originOf(url: string | undefined | null) {
	if (!url) return null
	try {
		return new URL(url).origin
	} catch {
		return null
	}
}

function safeChallengeValue(value: string) {
	return value.replace(/["\\\r\n]/g, ' ').trim()
}

export function buildProtectedResourceMetadata(baseURL: string) {
	const clean = baseURL.replace(/\/+$/, '')
	return {
		resource: mcpAudience(clean),
		authorization_servers: [`${clean}/api/auth`],
		scopes_supported: [...MCP_SCOPES, 'offline_access'],
		bearer_methods_supported: ['header'],
		resource_name: 'Hare MCP',
		resource_documentation: `${clean}/docs/mcp`,
	}
}

/**
 * The tool output schema `/mcp` advertises for an operation, or `undefined` when it declares none.
 * Every operation in the registry declares one, so every tool advertises structured output; array and
 * union roots are wrapped by the SDK for 2025-era clients (SEP-2106).
 */
export function mcpOutputSchemaFor(op: Operation) {
	return op.output
}

function buildMcpInputSchema(op: Operation) {
	const shape: Record<string, z.ZodTypeAny> =
		op.input instanceof z.ZodObject ? { ...op.input.shape } : {}
	if (op.permission.kind === 'org') {
		shape.orgId = z.string().min(1).describe('Organization ID')
	}
	return z.object(shape)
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
		parts.push(`error_description="${safeChallengeValue(options.errorDescription)}"`)
	}
	parts.push(`scope="${safeChallengeValue(MCP_SCOPES.join(' '))}"`)
	parts.push(`resource_metadata="${safeChallengeValue(options.resourceMetadataUrl)}"`)
	return `Bearer ${parts.join(', ')}`
}

function unauthorizedResponse(options: {
	message: string
	invalidToken: boolean
	resourceMetadataUrl: string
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
					resourceMetadataUrl: options.resourceMetadataUrl,
					errorDescription: options.invalidToken ? options.message : undefined,
				}),
			},
		},
	)
}

function insufficientScopeResponse(options: {
	requiredScope: McpScope
	resourceMetadataUrl: string
	id?: unknown
}) {
	const message = `This tool requires the "${options.requiredScope}" scope.`
	const challenge = `Bearer realm="hare", error="insufficient_scope", scope="${options.requiredScope}", error_description="${safeChallengeValue(message)}", resource_metadata="${options.resourceMetadataUrl}"`
	return Response.json(
		{
			jsonrpc: '2.0',
			id: options.id ?? null,
			error: {
				code: -32003,
				message,
				data: { error: 'insufficient_scope', required_scope: options.requiredScope },
			},
		},
		{
			status: 403,
			headers: {
				'cache-control': 'no-store',
				'www-authenticate': challenge,
			},
		},
	)
}

async function isPlatformAdmin(auth: Auth, userId: string) {
	const allowed = await auth.api.userHasPermission({
		body: { userId, permissions: { user: ['ban'] } },
	})
	return allowed.success
}

async function verifyMcpBearer(options: {
	auth: Auth
	db: Db
	request: Request
}): Promise<Principal> {
	const { auth, db, request } = options
	const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
	if (!token) {
		throw new OperationError('UNAUTHORIZED', 'Send an access token as Authorization: Bearer.')
	}

	const authContext = await auth.$context
	const baseURL = authContext.options.baseURL
	if (typeof baseURL !== 'string') {
		throw new Error('BETTER_AUTH_URL is not configured')
	}

	let userId: string | undefined
	let clientId: string | undefined
	let scopes: Set<string>
	let scopedOrganizationId: string | null = null

	try {
		const { payload } = await verifyHareJwt(db, token, {
			issuer: authContext.baseURL,
			audience: mcpAudience(baseURL.replace(/\/+$/, '')),
			algorithms: ['EdDSA'],
		})
		userId = typeof payload.sub === 'string' ? payload.sub : undefined
		clientId = typeof payload.azp === 'string' ? payload.azp : undefined
		const rawScope = typeof payload.scope === 'string' ? payload.scope : ''
		scopes = new Set(rawScope.split(/\s+/).filter(Boolean))
		scopedOrganizationId = typeof payload.org_id === 'string' ? payload.org_id : null
	} catch {
		throw new OperationError('UNAUTHORIZED', 'The access token is invalid or expired.')
	}

	if (!userId || !clientId) {
		throw new OperationError('UNAUTHORIZED', 'The access token is invalid or expired.')
	}

	const consentJoin = scopedOrganizationId
		? and(
				eq(oauthConsent.clientId, oauthClient.clientId),
				eq(oauthConsent.userId, user.id),
				eq(oauthConsent.referenceId, scopedOrganizationId),
			)
		: and(eq(oauthConsent.clientId, oauthClient.clientId), eq(oauthConsent.userId, user.id))

	const columns = {
		userId: user.id,
		userName: user.name,
		userEmail: user.email,
		userImage: user.image,
		userBanned: user.banned,
		clientId: oauthClient.clientId,
		clientDisabled: oauthClient.disabled,
		clientSkipConsent: oauthClient.skipConsent,
		consentId: oauthConsent.id,
	}
	const [row] = await lookingForDeletion(
		() =>
			db
				.select({ ...columns, closing: accountDeletions.userId })
				.from(user)
				.leftJoin(oauthClient, eq(oauthClient.clientId, clientId))
				.leftJoin(oauthConsent, consentJoin)
				.leftJoin(accountDeletions, eq(accountDeletions.userId, user.id))
				.where(eq(user.id, userId))
				.limit(1),
		async () =>
			(
				await db
					.select(columns)
					.from(user)
					.leftJoin(oauthClient, eq(oauthClient.clientId, clientId))
					.leftJoin(oauthConsent, consentJoin)
					.where(eq(user.id, userId))
					.limit(1)
			).map((found) => ({ ...found, closing: null })),
	)

	if (row?.closing) {
		throw new OperationError('UNAUTHORIZED', ACCOUNT_CLOSING_MESSAGE)
	}
	if (!row || row.userBanned) {
		throw new OperationError('UNAUTHORIZED', 'The access token is invalid or expired.')
	}
	if (!row.clientId || row.clientDisabled) {
		throw new OperationError('UNAUTHORIZED', 'This client is disabled or has been removed.')
	}
	if (!row.clientSkipConsent && !row.consentId) {
		throw new OperationError('UNAUTHORIZED', 'Access for this client has been revoked.')
	}

	return {
		user: {
			id: row.userId,
			name: row.userName,
			email: row.userEmail,
			image: row.userImage ?? null,
		},
		scopes,
		scopedOrganizationId,
		isPlatformAdmin: () => isPlatformAdmin(auth, row.userId),
	}
}

async function resolveMcpPrincipal(options: {
	auth: Auth
	db: Db
	request: Request
}): Promise<Principal | null> {
	const { auth, db, request } = options
	const authHeader = request.headers.get('authorization')

	if (authHeader && /^Bearer\s+/i.test(authHeader)) {
		return verifyMcpBearer({ auth, db, request })
	}

	const session = await auth.api.getSession({ headers: request.headers })
	if (!session) return null

	if (!SAFE_METHODS.has(request.method.toUpperCase())) {
		const authContext = await auth.$context
		const expected = originOf(
			typeof authContext.options.baseURL === 'string'
				? authContext.options.baseURL
				: authContext.baseURL,
		)
		const actual = originOf(request.headers.get('origin'))
		if (!expected || actual !== expected) {
			throw new OperationError('FORBIDDEN', 'Invalid origin.')
		}
	}

	return {
		user: {
			id: session.user.id,
			name: session.user.name,
			email: session.user.email,
			image: session.user.image ?? null,
		},
		activeOrganizationId: session.session.activeOrganizationId ?? null,
		isPlatformAdmin: () => isPlatformAdmin(auth, session.user.id),
	}
}

async function peekToolCalls(request: Request): Promise<Array<{ name: string; id?: unknown }>> {
	if (request.method.toUpperCase() !== 'POST') return []
	const contentType = request.headers.get('content-type') ?? ''
	if (!contentType.includes('application/json')) return []
	try {
		const body = await request.clone().json()
		const items = Array.isArray(body) ? body : [body]
		const calls: Array<{ name: string; id?: unknown }> = []
		for (const item of items) {
			const msg = item as { method?: unknown; params?: { name?: unknown }; id?: unknown } | null
			if (msg?.method === 'tools/call' && typeof msg.params?.name === 'string') {
				calls.push({ name: msg.params.name, id: msg.id })
			}
		}
		return calls
	} catch {
		return []
	}
}

/**
 * Drops `additionalProperties: false` from a generated JSON Schema, recursively.
 *
 * Zod's conversion closes every `strictObject` with `additionalProperties: false`, but MCP clients
 * cache `tools/list` across deploys. A definition field added after a client cached its schema
 * (e.g. `tools.selfSettings` in #1218) then fails validation on every call — "data/definition must
 * NOT have additional properties" — even though the server's own schema describes it. The advertised
 * schema is advisory; the server still parses every result with the Zod schema, so tolerating extra
 * keys here only stops a stale cache from rejecting a good result.
 */
function relaxAdditionalProperties(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(relaxAdditionalProperties)
	if (schema && typeof schema === 'object') {
		const out: Record<string, unknown> = {}
		for (const [key, value] of Object.entries(schema)) {
			if (key === 'additionalProperties' && value === false) continue
			out[key] = relaxAdditionalProperties(value)
		}
		return out
	}
	return schema
}

/**
 * Wraps a Standard Schema so the SDK's JSON Schema conversion runs once per process instead of
 * on every `tools/list` / `tools/call`. Validation still delegates to the original schema.
 */
export function withCachedJsonSchema<T extends StandardSchemaWithJSON>(schema: T): T {
	const standard = schema['~standard']
	const converter = standard.jsonSchema
	let input: Record<string, unknown> | undefined
	let output: Record<string, unknown> | undefined
	return {
		'~standard': {
			...standard,
			jsonSchema: {
				input: (options) =>
					(input ??= relaxAdditionalProperties(converter.input(options)) as Record<
						string,
						unknown
					>),
				output: (options) =>
					(output ??= relaxAdditionalProperties(converter.output(options)) as Record<
						string,
						unknown
					>),
			},
		},
	} as T
}

interface McpToolDescriptor {
	objectInput: z.ZodObject | null
	inputSchema: ReturnType<typeof buildMcpInputSchema>
	outputSchema?: NonNullable<Operation['output']>
	requiredScope: McpScope
	annotations: ReturnType<typeof mcpAnnotationsForOperation>
}

const toolDescriptors = new WeakMap<Operation, McpToolDescriptor>()

function toolDescriptorFor(op: Operation): McpToolDescriptor {
	let descriptor = toolDescriptors.get(op)
	if (!descriptor) {
		const outputSchema = mcpOutputSchemaFor(op)
		descriptor = {
			objectInput: op.input instanceof z.ZodObject ? op.input : null,
			inputSchema: withCachedJsonSchema(buildMcpInputSchema(op)),
			...(outputSchema ? { outputSchema: withCachedJsonSchema(outputSchema) } : {}),
			requiredScope: mcpScopeForOperation(op),
			annotations: mcpAnnotationsForOperation(op),
		}
		toolDescriptors.set(op, descriptor)
	}
	return descriptor
}

export function createHareMcpServer(options: { deps: OperationDeps; principal: Principal }) {
	const { deps, principal } = options
	const server = new McpServer({ name: 'hare', version: '2.0.0' })

	for (const op of operations) {
		if (isMcpExcludedOperation(op)) continue

		const { objectInput, inputSchema, outputSchema, requiredScope, annotations } =
			toolDescriptorFor(op)

		server.registerTool(
			op.name,
			{
				title: op.name,
				description: op.summary,
				inputSchema,
				...(outputSchema ? { outputSchema } : {}),
				annotations,
			},
			async (args: Record<string, unknown>) => {
				if (principal.scopes && !principal.scopes.has(requiredScope)) {
					return {
						isError: true,
						content: [
							{
								type: 'text' as const,
								text: `INSUFFICIENT_SCOPE: This tool requires the "${requiredScope}" scope.`,
							},
						],
					}
				}

				let orgId: string | undefined
				let rawInput: unknown = undefined

				if (op.permission.kind === 'org') {
					orgId = typeof args.orgId === 'string' ? args.orgId : undefined
					if (objectInput) {
						if ('orgId' in objectInput.shape) {
							rawInput = args
						} else {
							const { orgId: _ignored, ...rest } = args
							rawInput = rest
						}
					}
				} else if (objectInput) {
					rawInput = args
				}

				try {
					const result = await invoke(op, deps, principal, rawInput, orgId)
					return {
						content: [{ type: 'text' as const, text: JSON.stringify(result) }],
						...(outputSchema ? { structuredContent: result } : {}),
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

export async function handleMcpRequest(
	request: Request,
	options?: { rateLimitEnv?: RateLimitEnv },
): Promise<Response> {
	const rlEnv = options?.rateLimitEnv ?? env
	const ipLimited = await enforceRateLimit({ request, env: rlEnv, bucket: 'mcp' })
	if (ipLimited) return ipLimited

	const allowedOrigins = allowedMcpOrigins()
	const originRejection = validateMcpOrigin(request, allowedOrigins)
	if (originRejection) return originRejection

	const auth = getAuth()
	const db = createDb(env.DB)
	const resourceMetadataUrl = protectedResourceMetadataUrl(request)

	let principal: Principal | null
	try {
		principal = await resolveMcpPrincipal({ auth, db, request })
	} catch (error) {
		if (error instanceof OperationError) {
			if (error.httpStatus === 401) {
				return unauthorizedResponse({
					message: error.message,
					invalidToken: true,
					resourceMetadataUrl,
				})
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
			message: 'Sign in or send an access token as Authorization: Bearer.',
			invalidToken: false,
			resourceMetadataUrl,
		})
	}

	const userLimited = await enforceRateLimit({
		request,
		env: rlEnv,
		bucket: 'mcp',
		userId: principal.user.id,
	})
	if (userLimited) return userLimited

	// Return HTTP 403 insufficient_scope with WWW-Authenticate before MCP dispatch when a
	// scoped bearer token calls a tool outside its granted scopes (RFC 6750 §3.1 / RFC 9728).
	if (principal.scopes) {
		const calls = await peekToolCalls(request)
		for (const call of calls) {
			const requiredScope = MCP_TOOL_SCOPES.get(call.name)
			if (requiredScope && !principal.scopes.has(requiredScope)) {
				return insufficientScopeResponse({
					requiredScope,
					resourceMetadataUrl,
					id: call.id,
				})
			}
		}
	}

	const deps = buildOperationDeps({ request })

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
