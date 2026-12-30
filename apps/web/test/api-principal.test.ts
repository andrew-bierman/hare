import { APIError } from 'better-auth/api'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const bearer = vi.hoisted(() => ({
	requireBearer: vi.fn(),
}))

vi.mock('../src/lib/api-v1.server', () => bearer)

import { resolveApiPrincipal } from '../src/lib/api-principal.server'

const caller = {
	id: 'user-1',
	name: 'Ada',
	email: 'ada@example.test',
	image: null,
}

const db = {} as Parameters<typeof resolveApiPrincipal>[0]['db']

function fakeAuth(options: {
	session?: {
		user: { id: string; name: string; email: string; image?: string | null }
		session: { activeOrganizationId?: string | null }
	} | null
	baseURL?: string
	contextBaseURL?: string
	allowed?: boolean
}) {
	const userHasPermission = vi.fn().mockResolvedValue({ success: options.allowed ?? true })
	const getSession = vi.fn().mockResolvedValue(options.session ?? null)
	const auth = {
		api: { getSession, userHasPermission },
		$context: Promise.resolve({
			options: {
				baseURL: options.contextBaseURL ?? options.baseURL,
			},
			baseURL: options.baseURL,
		}),
	}
	return {
		auth: auth as unknown as Parameters<typeof resolveApiPrincipal>[0]['auth'],
		getSession,
		userHasPermission,
	}
}

beforeEach(() => {
	bearer.requireBearer.mockReset()
})

describe('resolveApiPrincipal', () => {
	it('resolves a bearer token into a principal with lazy platform-admin checks', async () => {
		bearer.requireBearer.mockResolvedValue(caller)
		const { auth, userHasPermission } = fakeAuth({ allowed: true })

		const principal = await resolveApiPrincipal({
			auth,
			db,
			request: new Request('https://hare.test/api/v1/me', {
				headers: { authorization: 'bearer token-1' },
			}),
		})

		expect(principal).toMatchObject({
			user: { id: 'user-1', name: 'Ada', email: 'ada@example.test', image: null },
		})
		expect(userHasPermission).not.toHaveBeenCalled()
		await expect(principal?.isPlatformAdmin()).resolves.toBe(true)
		expect(userHasPermission).toHaveBeenCalledWith({
			body: { userId: 'user-1', permissions: { user: ['ban'] } },
		})
	})

	it('turns better-auth bearer failures into UNAUTHORIZED operation errors', async () => {
		bearer.requireBearer.mockRejectedValue(
			new APIError('UNAUTHORIZED', { message: 'The access token is invalid or expired.' }),
		)
		const { auth } = fakeAuth({})

		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/me', {
					headers: { authorization: 'Bearer expired' },
				}),
			}),
		).rejects.toMatchObject({
			name: 'OperationError',
			status: 'UNAUTHORIZED',
			httpStatus: 401,
			message: 'The access token is invalid or expired.',
		})
	})

	it('rethrows unexpected bearer failures', async () => {
		bearer.requireBearer.mockRejectedValue(new Error('JWKS table unavailable'))
		const { auth } = fakeAuth({})

		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/me', {
					headers: { authorization: 'Bearer token' },
				}),
			}),
		).rejects.toThrow('JWKS table unavailable')
	})

	it('ignores malformed Bearer headers without a token and treats the request as cookie-only', async () => {
		const { auth, getSession } = fakeAuth({ session: null })
		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/me', {
					headers: { authorization: 'Bearer' },
				}),
			}),
		).resolves.toBeNull()
		expect(bearer.requireBearer).not.toHaveBeenCalled()
		expect(getSession).toHaveBeenCalledTimes(1)
	})

	it('resolves a cookie session with its active organization and admin check', async () => {
		const { auth, userHasPermission } = fakeAuth({
			session: {
				user: { id: 'user-2', name: 'Grace', email: 'grace@example.test', image: null },
				session: { activeOrganizationId: 'org-9' },
			},
			allowed: false,
		})

		const principal = await resolveApiPrincipal({
			auth,
			db,
			request: new Request('https://hare.test/api/v1/orgs', { method: 'GET' }),
		})

		expect(principal).toMatchObject({
			user: { id: 'user-2', name: 'Grace', email: 'grace@example.test', image: null },
			activeOrganizationId: 'org-9',
		})
		await expect(principal?.isPlatformAdmin()).resolves.toBe(false)
		expect(userHasPermission).toHaveBeenCalledTimes(1)
	})

	it('allows same-origin cookie mutations and rejects missing or foreign origins', async () => {
		const session = {
			user: { id: 'user-2', name: 'Grace', email: 'grace@example.test' },
			session: {},
		}
		const { auth } = fakeAuth({ session, baseURL: 'https://hare.test' })

		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/orgs', {
					method: 'POST',
					headers: { origin: 'https://hare.test' },
				}),
			}),
		).resolves.toMatchObject({ user: { id: 'user-2' } })

		for (const origin of [undefined, 'https://evil.test', 'not a url']) {
			const headers = new Headers()
			if (origin !== undefined) headers.set('origin', origin)
			await expect(
				resolveApiPrincipal({
					auth,
					db,
					request: new Request('https://hare.test/api/v1/orgs', { method: 'POST', headers }),
				}),
			).rejects.toMatchObject({
				name: 'OperationError',
				status: 'FORBIDDEN',
				httpStatus: 403,
				message: 'Invalid origin.',
			})
		}
	})

	it('falls back to the context baseURL and allows HEAD requests without an origin', async () => {
		const session = {
			user: { id: 'user-3', name: 'Linus', email: 'linus@example.test' },
			session: {},
		}
		const { auth } = fakeAuth({ session, contextBaseURL: 'https://hare.test' })

		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/orgs', { method: 'HEAD' }),
			}),
		).resolves.toMatchObject({ user: { id: 'user-3' } })

		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/orgs', {
					method: 'DELETE',
					headers: { origin: 'https://hare.test' },
				}),
			}),
		).resolves.toMatchObject({ user: { id: 'user-3' } })
	})

	it('rejects mutations when the deployment base URL cannot be determined', async () => {
		const { auth } = fakeAuth({
			session: {
				user: { id: 'user-4', name: 'Ken', email: 'ken@example.test' },
				session: {},
			},
		})

		await expect(
			resolveApiPrincipal({
				auth,
				db,
				request: new Request('https://hare.test/api/v1/orgs', {
					method: 'PATCH',
					headers: { origin: 'https://hare.test' },
				}),
			}),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Invalid origin.' })
	})

	it('memoizes repeated isPlatformAdmin checks on the same principal', async () => {
		const { auth, userHasPermission } = fakeAuth({
			session: {
				user: { id: 'user-5', name: 'Ada', email: 'ada@example.test' },
				session: {},
			},
			allowed: true,
		})

		const principal = await resolveApiPrincipal({
			auth,
			db,
			request: new Request('https://hare.test/api/v1/admin', { method: 'GET' }),
		})
		expect(principal).not.toBeNull()
		if (!principal) throw new Error('Expected principal')
		const [first, second] = await Promise.all([
			principal.isPlatformAdmin(),
			principal.isPlatformAdmin(),
		])
		expect(first).toBe(true)
		expect(second).toBe(true)
		expect(userHasPermission).toHaveBeenCalledTimes(1)
	})
})
