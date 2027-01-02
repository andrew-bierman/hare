// An administrator signed in as someone may look and may stop. Every other Better Auth endpoint is refused,
// including any added later.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { auth, signUp } from './helpers'

// test/wrangler.jsonc's BETTER_AUTH_URL.
const BASE = 'https://hare.test'
const REFUSAL = 'This cannot be done while signed in as someone else.'

const ALLOWED = new Set([
	'/get-session',
	'/sign-out',
	'/admin/stop-impersonating',
	'/admin/has-permission',
	'/list-accounts',
	'/organization/set-active',
	'/organization/get-active-member',
	'/organization/get-active-member-role',
	'/organization/get-full-organization',
	'/organization/get-organization',
	'/organization/get-invitation',
	'/organization/has-permission',
	'/organization/list',
	'/organization/list-invitations',
	'/organization/list-members',
	'/organization/list-user-invitations',
	'/oauth2/get-client',
	'/oauth2/get-clients',
	'/oauth2/get-consent',
	'/oauth2/get-consents',
	'/oauth2/public-client',
	'/oauth2/public-client-prelogin',
	'/jwks',
	'/ok',
	'/error',
])

type Endpoint = {
	path?: string
	options?: { method?: string | string[]; metadata?: { SERVER_ONLY?: boolean } }
}

/** Every endpoint this configuration serves over HTTP. */
const endpoints = Object.values(auth.api as unknown as Record<string, Endpoint>).flatMap(
	({ path, options }) =>
		path &&
		!options?.metadata?.SERVER_ONLY &&
		// Blocked for everyone (`disabledPaths`).
		path !== '/admin/remove-user'
			? [options?.method ?? 'GET'].flat().map((method) => [method, path] as const)
			: [],
)

let cookie = ''

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const admin = await signUp(`admin-${crypto.randomUUID()}@example.com`, { role: 'admin' })
	const other = await signUp(`other-${crypto.randomUUID()}@example.com`)
	const response = await auth.handler(
		new Request(`${BASE}/api/auth/admin/impersonate-user`, {
			method: 'POST',
			headers: {
				cookie: admin.headers.get('cookie') ?? '',
				'content-type': 'application/json',
				origin: BASE,
			},
			body: JSON.stringify({ userId: other.user.id }),
		}),
	)
	expect(response.status).toBe(200)
	// The response clears cookies before setting them, so the last value of each name counts.
	const cookies = new Map(
		response.headers.getSetCookie().map((value) => {
			const pair = value.split(';')[0] ?? ''
			return [pair.slice(0, pair.indexOf('=')), pair]
		}),
	)
	cookie = [...cookies.values()].filter((pair) => !pair.endsWith('=')).join('; ')
})

const call = (method: string, path: string) => {
	// These take a form, and answer a JSON body with 415 before anything else looks at it.
	const form = [
		'/oauth2/authorize',
		'/oauth2/token',
		'/oauth2/revoke',
		'/oauth2/introspect',
		'/oauth2/userinfo',
		'/oauth2/end-session/confirm',
	].includes(path)
	return auth.handler(
		new Request(`${BASE}/api/auth${path.replace(/:[a-z]+/gi, 'x')}`, {
			method,
			headers: {
				cookie,
				origin: BASE,
				'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
			},
			...(method === 'GET' ? {} : { body: form ? 'token=x' : '{}' }),
		}),
	)
}

describe('an administrator signed in as someone', () => {
	it('is checked against the endpoints that matter', () => {
		const paths = endpoints.map(([, path]) => path)
		expect(paths).toEqual(
			expect.arrayContaining(['/get-access-token', '/refresh-token', '/unlink-account']),
		)
	})

	it.each(endpoints.filter(([, path]) => !ALLOWED.has(path)))(
		'is refused %s %s',
		async (method, path) => {
			const response = await call(method, path)
			expect(await response.text()).toContain(REFUSAL)
			expect(response.status).toBe(403)
		},
	)

	// Ending the session last, so the others run with it.
	it.each(
		endpoints
			.filter(([, path]) => ALLOWED.has(path))
			.sort(([, a]) => (/stop-impersonating|sign-out/.test(a) ? 1 : -1)),
	)('may still use %s %s', async (method, path) => {
		expect(await (await call(method, path)).text()).not.toContain(REFUSAL)
	})
})
