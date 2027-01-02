// Ported from Tern `test/mcp-server.ts`.
/**
 * A tiny MCP server over Streamable HTTP (JSON responses only), optionally
 * behind a minimal OAuth 2.1 authorization server: protected-resource and
 * authorization-server metadata, dynamic client registration, and a token
 * endpoint. Tests serve it with serveFakes(), so nothing touches the network.
 */

type JsonRpc = {
	jsonrpc: '2.0'
	id?: string | number
	method: string
	params?: { protocolVersion?: string }
}

export interface FakeMcpServer {
	origin: string
	url: string
	/** Handles a request to this server's origin. */
	fetch(request: Request): Promise<Response>
	/** How many times each OAuth endpoint was called. */
	calls: { register: number; token: number }
	/** Request headers seen on each `/mcp` request, in order (names lowercased). */
	requestHeaders: Array<Record<string, string>>
	/** Static header the server requires on `/mcp` requests; null accepts any. */
	requiredHeader: { name: string; value: string } | null
	/** The `grant_type`, `resource`, `scope`, `code` and `code_verifier` of each token request, in order. */
	tokenRequests: Array<{
		grant_type?: string
		resource?: string
		scope?: string
		code?: string
		code_verifier?: string
	}>
	/** The body of each token revocation request, in order. */
	revocations: Array<Record<string, string>>
	/** Serves its authorization server metadata as OpenID discovery only. */
	openIdOnly: boolean
	/** Names of tools invoked via `tools/call`. */
	toolCalls: string[]
	/** Delays every MCP response by this many milliseconds, like a slow network. */
	latencyMs: number
}

/** A tool definition the size of a typical real MCP server's. */
function sizedTool(prefix: string, index: number) {
	return {
		name: `${prefix}_op_${index}`,
		description: `Operation ${index} of the ${prefix} server: looks up, filters and returns records about sessions, rigs, beads and dispatch queues, with paging. Use it when the user asks about item ${index}.`,
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string', description: 'The record id' },
				limit: { type: 'integer', description: 'Most records to return', minimum: 1, maximum: 100 },
				cursor: { type: 'string', description: 'Paging cursor from an earlier call' },
				status: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Which records' },
			},
			required: ['id'],
		},
	}
}

export function fakeMcpServer(options: {
	origin: string
	toolName: string
	oauth?: boolean
	/** Text the tool answers with; `<toolName> ok` by default. */
	outputText?: string
	/** Answers every call with this text as an MCP error. */
	errorText?: string
	/** Optional MCP annotations attached to the primary `toolName`. */
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
	/** Additional custom tools to expose alongside `toolName`. */
	customTools?: Array<{
		name: string
		description?: string
		annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
	}>
	/** The single scope an OAuth server advertises; defaults to `mcp:tools`. */
	oauthScope?: string
	/** Static header the server requires on `/mcp` requests. */
	header?: { name: string; value: string }
	/**
	 * More tools listed beside `toolName`, shaped like a real server's (a
	 * paragraph of description, a few typed parameters), for measuring what a
	 * large server adds to each request.
	 */
	extraTools?: number
}): FakeMcpServer {
	const { origin, toolName } = options
	const url = `${origin}/mcp`
	const oauthScope = options.oauthScope ?? 'mcp:tools'
	const issued = new Set<string>()
	const calls = { register: 0, token: 0 }
	const tokenRequests: FakeMcpServer['tokenRequests'] = []
	const toolCalls: string[] = []

	function rpc(message: JsonRpc & { params?: { protocolVersion?: string; name?: string } }) {
		switch (message.method) {
			case 'initialize':
				return {
					protocolVersion: message.params?.protocolVersion,
					capabilities: { tools: {} },
					serverInfo: { name: `fake-${toolName}`, version: '1.0.0' },
				}
			case 'tools/list':
				return {
					tools: [
						{
							name: toolName,
							description: `Test tool ${toolName}`,
							inputSchema: { type: 'object', properties: {} },
							...(options.annotations && { annotations: options.annotations }),
						},
						...(options.customTools ?? []).map((t) => ({
							name: t.name,
							description: t.description ?? `Test tool ${t.name}`,
							inputSchema: { type: 'object', properties: {} },
							...(t.annotations && { annotations: t.annotations }),
						})),
						...Array.from({ length: options.extraTools ?? 0 }, (_, i) =>
							sizedTool(toolName, i + 1),
						),
					],
				}
			case 'tools/call': {
				const called = message.params?.name ?? toolName
				toolCalls.push(called)
				if (options.errorText)
					return { isError: true, content: [{ type: 'text', text: options.errorText }] }
				return { content: [{ type: 'text', text: options.outputText ?? `${called} ok` }] }
			}
			case 'ping':
				return {}
			default:
				return undefined
		}
	}

	async function mcp(request: Request) {
		if (server.latencyMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, server.latencyMs))
		}
		server.requestHeaders.push(Object.fromEntries(request.headers.entries()))
		if (
			server.requiredHeader &&
			request.headers.get(server.requiredHeader.name) !== server.requiredHeader.value
		) {
			return new Response('Unauthorized', { status: 401 })
		}
		if (options.oauth) {
			const token = request.headers.get('Authorization')?.replace(/^Bearer /, '')
			if (!token || !issued.has(token)) {
				return new Response('Unauthorized', {
					status: 401,
					headers: {
						'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${oauthScope}"`,
					},
				})
			}
		}
		if (request.method !== 'POST') return new Response(null, { status: 405 })
		const body = (await request.json()) as JsonRpc | JsonRpc[]
		const messages = Array.isArray(body) ? body : [body]
		const replies = messages
			.filter((m) => m.id !== undefined)
			.map((m) => {
				const result = rpc(m)
				return result === undefined
					? { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }
					: { jsonrpc: '2.0', id: m.id, result }
			})
		if (replies.length === 0) return new Response(null, { status: 202 })
		return Response.json(Array.isArray(body) ? replies : replies[0])
	}

	async function fetch(request: Request): Promise<Response> {
		const { pathname } = new URL(request.url)
		if (pathname === '/mcp') return mcp(request)
		if (!options.oauth) return new Response('Not found', { status: 404 })

		if (pathname.startsWith('/.well-known/oauth-protected-resource')) {
			return Response.json({
				resource: url,
				authorization_servers: [origin],
				scopes_supported: [oauthScope],
			})
		}
		const metadataPath = server.openIdOnly ? 'openid-configuration' : 'oauth-authorization-server'
		if (pathname.startsWith(`/.well-known/${metadataPath}`)) {
			return Response.json({
				issuer: origin,
				authorization_endpoint: `${origin}/authorize`,
				token_endpoint: `${origin}/token`,
				registration_endpoint: `${origin}/register`,
				revocation_endpoint: `${origin}/revoke`,
				response_types_supported: ['code'],
				grant_types_supported: ['authorization_code', 'refresh_token'],
				code_challenge_methods_supported: ['S256'],
				token_endpoint_auth_methods_supported: ['none'],
			})
		}
		if (pathname === '/register' && request.method === 'POST') {
			calls.register++
			const metadata = (await request.json()) as Record<string, unknown>
			return Response.json(
				{
					...metadata,
					client_id: `client-${crypto.randomUUID()}`,
					client_id_issued_at: Math.floor(Date.now() / 1000),
					token_endpoint_auth_method: 'none',
				},
				{ status: 201 },
			)
		}
		if (pathname === '/revoke' && request.method === 'POST') {
			server.revocations.push(Object.fromEntries(new URLSearchParams(await request.text())))
			return new Response(null, { status: 200 })
		}
		if (pathname === '/token' && request.method === 'POST') {
			calls.token++
			const params = new URLSearchParams(await request.text())
			tokenRequests.push({
				grant_type: params.get('grant_type') ?? undefined,
				resource: params.get('resource') ?? undefined,
				scope: params.get('scope') ?? undefined,
				code: params.get('code') ?? undefined,
				code_verifier: params.get('code_verifier') ?? undefined,
			})
			const token = `token-${crypto.randomUUID()}`
			issued.add(token)
			return Response.json({
				access_token: token,
				token_type: 'Bearer',
				expires_in: 3600,
				refresh_token: `refresh-${crypto.randomUUID()}`,
			})
		}
		return new Response('Not found', { status: 404 })
	}

	const server: FakeMcpServer = {
		origin,
		url,
		fetch,
		calls,
		requestHeaders: [],
		requiredHeader: options.header ?? null,
		tokenRequests,
		revocations: [],
		openIdOnly: false,
		toolCalls,
		latencyMs: 0,
	}
	return server
}
