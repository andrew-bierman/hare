// Who may reach an agent instance. Every routed request carries a connect token from hare-web;
// the route guard shape follows Tern `src/server.ts` authorize().
import { createDb, hasMemberAccess, loadMemberAccess } from '@hare/data'
import {
	CONNECT_AUDIENCE,
	CONNECT_CLASSES,
	CONNECT_TOKEN_PARAM,
	type ConnectClaims,
	readJwks,
} from '@hare/data/connect'
import { createLocalJWKSet, jwtVerify } from 'jose'

/** Identity headers the DO trusts. Any client-sent `x-hare-*` header is dropped first. */
const USER_HEADER = 'x-hare-user'
const ORG_HEADER = 'x-hare-org'
const AGENT_HEADER = 'x-hare-agent'

const forbidden = () => new Response('Forbidden', { status: 403 })

/** Drops every client-sent `x-hare-*` header. */
function withoutHareHeaders(request: Request) {
	const headers = new Headers(request.headers)
	for (const key of [...headers.keys()]) if (key.startsWith('x-hare-')) headers.delete(key)
	return headers
}

/**
 * The MCP OAuth callback: a provider's redirect back to `/agents/hare-chat/{name}/callback` with a `state`.
 * It is the one route without a connect token (the browser arrives from the provider, not from hare-web);
 * the SDK redeems `state` only for a sign-in this instance started, and answers anything else with an error.
 */
function isOAuthCallback(request: Request, route: { className: string; name: string }) {
	if (request.method !== 'GET' || request.headers.get('upgrade')) return false
	const url = new URL(request.url)
	if (!url.searchParams.get('state')) return false
	const cls = Object.entries(CONNECT_CLASSES).find(([, name]) => name === route.className)?.[0]
	return !!cls && url.pathname === `/agents/${cls}/${encodeURIComponent(route.name)}/callback`
}

/**
 * Verifies the connect token for a matched agent route and that its user is still an unbanned member of
 * the agent's org, and returns the request to forward, with hare's identity headers set from the token,
 * or a 403.
 */
export async function authorize(
	request: Request,
	route: { className: string; name: string },
	env: Env,
): Promise<Request | Response> {
	const issuer = env.HARE_WEB_ORIGIN
	if (!issuer) return forbidden()
	// No identity headers: the callback acts for whoever started the sign-in, which `state` already names.
	if (isOAuthCallback(request, route))
		return new Request(request, { headers: withoutHareHeaders(request) })
	// Browsers always send Origin on a WebSocket upgrade; native clients and same-origin GETs may not.
	const origin = request.headers.get('origin')
	if (origin && origin !== issuer) return forbidden()

	const token = new URL(request.url).searchParams.get(CONNECT_TOKEN_PARAM)
	if (!token) return forbidden()
	const db = createDb(env.DB)
	let claims: ConnectClaims
	try {
		const { payload } = await jwtVerify<ConnectClaims>(
			token,
			createLocalJWKSet(await readJwks(db)),
			{
				issuer,
				audience: CONNECT_AUDIENCE,
				algorithms: ['EdDSA'],
				requiredClaims: ['exp', 'sub', 'oid', 'aid', 'cls', 'do'],
			},
		)
		claims = payload
	} catch {
		return forbidden()
	}
	if (CONNECT_CLASSES[claims.cls] !== route.className || claims.do !== route.name)
		return forbidden()
	// A token outlives a removal or ban by up to its lifetime, so membership is read again on every use.
	const access = await loadMemberAccess(db, { agentId: claims.aid, userId: claims.sub })
	if (!hasMemberAccess(access) || access.organizationId !== claims.oid) return forbidden()

	const headers = withoutHareHeaders(request)
	headers.set(USER_HEADER, claims.sub)
	headers.set(ORG_HEADER, claims.oid)
	headers.set(AGENT_HEADER, claims.aid)
	return new Request(request, { headers })
}
