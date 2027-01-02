// An administrator signed in as someone may look and may stop. Every other Better Auth endpoint is refused,
// including any added later.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { invitation } from '@hare/data/auth-schema'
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
	'/organization/has-permission',
	'/organization/list',
	'/organization/list-members',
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

const ENDING = new Set(['/admin/stop-impersonating', '/sign-out'])
const INVITE = 'invite-link-1'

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
let adminId = ''
let organizationId = ''

/** An administrator signed in as a fresh person, who has a pending invite link. */
async function impersonate() {
	const admin = await signUp(`admin-${crypto.randomUUID()}@example.com`, { role: 'admin' })
	adminId = admin.user.id
	const other = await signUp(`other-${crypto.randomUUID()}@example.com`)
	// A pending invite link is a way into the organization for whoever has its id.
	const mine = await auth.api.getFullOrganization({ headers: other.headers })
	organizationId = mine?.id ?? ''
	await createDb(env.DB)
		.insert(invitation)
		.values({
			id: `${INVITE}-${organizationId}`,
			organizationId,
			email: 'link-invite',
			role: 'member',
			status: 'pending',
			expiresAt: new Date(Date.now() + 60_000),
			inviterId: other.user.id,
		})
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
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	await impersonate()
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

	// The two that end the session are tried below.
	it.each(endpoints.filter(([, path]) => ALLOWED.has(path) && !ENDING.has(path)))(
		'may still use %s %s',
		async (method, path) => {
			expect(await (await call(method, path)).text()).not.toContain(REFUSAL)
		},
	)

	it('sees the organization without its invitations, and gets no token beside the session', async () => {
		const full = await call('GET', '/organization/get-full-organization')
		expect(full.status).toBe(200)
		const body = await full.text()
		expect(body).toContain(organizationId)
		expect(body).not.toContain(INVITE)
		expect((await call('GET', '/get-session')).headers.get('set-auth-jwt')).toBeNull()
	})

	it('can stop, and is the administrator again', async () => {
		const stopped = await call('POST', '/admin/stop-impersonating')
		expect(stopped.status).toBe(200)
		expect(await stopped.text()).toContain(adminId)
		expect(stopped.headers.getSetCookie().join()).toContain('session_token=')
	})

	it('can sign out', async () => {
		// The one above ended that session.
		await impersonate()
		expect(await (await call('GET', '/get-session')).text()).toContain('impersonatedBy')
		expect((await call('POST', '/sign-out')).status).toBe(200)
		expect(await (await call('GET', '/get-session')).text()).toBe('null')
	})
})
