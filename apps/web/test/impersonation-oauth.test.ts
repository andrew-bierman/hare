// A token outlives the impersonation it was obtained in, so no authorization code is issued to one.
import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { NATIVE_CLIENT } from '../src/lib/auth'
import { signUp } from './helpers'

// test/wrangler.jsonc's BETTER_AUTH_URL.
const BASE = 'https://hare.test'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

const authorizeURL = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
	client_id: NATIVE_CLIENT.clientId,
	response_type: 'code',
	redirect_uri: NATIVE_CLIENT.redirectUri,
	scope: NATIVE_CLIENT.scopes.join(' '),
	state: 'state-1',
	code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
	code_challenge_method: 'S256',
})}`

const authorize = (cookie: string) =>
	exports.default.fetch(authorizeURL, { headers: { cookie }, redirect: 'manual' })

async function impersonation(body: Record<string, unknown> = {}) {
	const admin = await signUp(`admin-${crypto.randomUUID()}@example.com`, { role: 'admin' })
	const other = await signUp(`other-${crypto.randomUUID()}@example.com`)
	const response = await exports.default.fetch(`${BASE}/api/auth/admin/impersonate-user`, {
		method: 'POST',
		headers: {
			cookie: admin.headers.get('cookie') ?? '',
			'content-type': 'application/json',
			origin: BASE,
		},
		body: JSON.stringify({ userId: other.user.id, ...body }),
		redirect: 'manual',
	})
	// The response clears cookies before setting them, so the last value of each name counts.
	const cookies = new Map(
		response.headers.getSetCookie().map((value) => {
			const pair = value.split(';')[0] ?? ''
			return [pair.slice(0, pair.indexOf('=')), pair]
		}),
	)
	const cookie = [...cookies.values()].filter((pair) => !pair.endsWith('=')).join('; ')
	return { response, cookie, other }
}

it('issues a code to a person signed in as themselves', async () => {
	const person = await signUp(`self-${crypto.randomUUID()}@example.com`)
	const response = await authorize(person.headers.get('cookie') ?? '')
	expect(response.headers.get('location')).toContain('code=')
})

it('issues no code to an administrator signed in as someone', async () => {
	const { response, cookie } = await impersonation()
	expect(response.status).toBe(200)
	const refused = await authorize(cookie)
	expect(refused.status).toBe(403)
	expect(refused.headers.get('location')).toBeNull()
})

it('issues no code to an authorization resumed by the impersonation itself', async () => {
	const signedOut = await exports.default.fetch(authorizeURL, { redirect: 'manual' })
	const query = new URL(signedOut.headers.get('location') ?? '', BASE).search.slice(1)
	const { response } = await impersonation({ oauth_query: query })
	expect(await response.text()).not.toContain('code=')
	expect(response.headers.get('location') ?? '').not.toContain('code=')
})
