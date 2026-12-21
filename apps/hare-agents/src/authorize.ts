// Who may reach an agent instance. Every routed request carries a connect token from hare-web;
// the route guard shape follows Tern `src/server.ts` authorize().
import { createDb } from '@hare/data'
import {
	CONNECT_AUDIENCE,
	CONNECT_CLASSES,
	CONNECT_TOKEN_PARAM,
	type ConnectClaims,
	readJwks,
} from '@hare/data/connect'
import { createLocalJWKSet, jwtVerify } from 'jose'

/** Identity headers the DO trusts. Any client-sent `x-hare-*` header is dropped first. */
export const USER_HEADER = 'x-hare-user'
export const ORG_HEADER = 'x-hare-org'
export const AGENT_HEADER = 'x-hare-agent'

const forbidden = () => new Response('Forbidden', { status: 403 })

/**
 * Verifies the connect token for a matched agent route and returns the request to forward, with
 * hare's identity headers set from the token, or a 403.
 */
export async function authorize(
	request: Request,
	route: { className: string; name: string },
	env: Env,
): Promise<Request | Response> {
	const issuer = env.HARE_WEB_ORIGIN
	if (!issuer) return forbidden()
	// Browsers always send Origin on a WebSocket upgrade; native clients and same-origin GETs may not.
	const origin = request.headers.get('origin')
	if (origin && origin !== issuer) return forbidden()

	const token = new URL(request.url).searchParams.get(CONNECT_TOKEN_PARAM)
	if (!token) return forbidden()
	let claims: ConnectClaims
	try {
		const { payload } = await jwtVerify<ConnectClaims>(
			token,
			createLocalJWKSet(await readJwks(createDb(env.DB))),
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

	const headers = new Headers(request.headers)
	for (const key of [...headers.keys()]) if (key.startsWith('x-hare-')) headers.delete(key)
	headers.set(USER_HEADER, claims.sub)
	headers.set(ORG_HEADER, claims.oid)
	headers.set(AGENT_HEADER, claims.aid)
	return new Request(request, { headers })
}
