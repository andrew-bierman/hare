import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { signInErrorMessage } from '../src/components/login-form'
import { createAuth, handleAuthRequest } from '../src/lib/auth'
import { fetchGithubUserInfo } from '../src/lib/github-user-info'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ clear: vi.fn() }) }))
vi.mock('@/lib/auth-client', () => ({ authClient: {} }))

const ALLOWED_ID = 94939237
const profile = (id: number) => ({
	id,
	login: 'octo',
	name: 'Octo Cat',
	email: null,
	avatar_url: 'https://avatars.example/octo',
})
const emails = [{ email: 'octo@example.com', primary: true, verified: true }]
const json = (body: unknown, init?: ResponseInit) => Response.json(body, init)

/** A GitHub API stand-in: answers `/user` from the queue in order, then `/user/emails`. */
function githubApi(userResponses: Array<() => Response | Promise<Response>>) {
	const calls: Array<{ url: string; headers: Headers }> = []
	const fetchLike = async (input: string, init: RequestInit) => {
		calls.push({ url: input, headers: new Headers(init.headers) })
		if (input.endsWith('/user/emails')) return json(emails)
		const next = userResponses.shift()
		if (!next) throw new Error('unexpected GitHub call')
		return next()
	}
	return { calls, fetchLike }
}

describe('fetchGithubUserInfo', () => {
	it('returns the GitHub id on the raw profile and the verified primary email', async () => {
		const api = githubApi([() => json(profile(ALLOWED_ID))])
		const result = await fetchGithubUserInfo({ accessToken: 'tok', fetch: api.fetchLike })
		expect(result).toMatchObject({
			ok: true,
			info: {
				user: { name: 'Octo Cat', email: 'octo@example.com', emailVerified: true },
				data: { id: ALLOWED_ID },
			},
		})
		expect(api.calls.map((c) => c.url)).toEqual([
			'https://api.github.com/user',
			'https://api.github.com/user/emails',
		])
		expect(api.calls[0]?.headers.get('user-agent')).toBe('hare')
	})

	it('retries a 5xx and a network error, then succeeds', async () => {
		const api = githubApi([
			() => new Response('bad gateway', { status: 502 }),
			() => {
				throw new TypeError('network down')
			},
			() => json(profile(ALLOWED_ID)),
		])
		const result = await fetchGithubUserInfo({
			accessToken: 'tok',
			fetch: api.fetchLike,
			backoffMs: [0],
		})
		expect(result.ok).toBe(true)
	})

	it('reports the status after the retries run out, without the token', async () => {
		const api = githubApi([
			() => json({ message: 'Server Error' }, { status: 500 }),
			() => json({ message: 'Server Error' }, { status: 500 }),
			() => json({ message: 'Server Error' }, { status: 503 }),
		])
		const result = await fetchGithubUserInfo({
			accessToken: 'secret-token',
			fetch: api.fetchLike,
			backoffMs: [0],
		})
		expect(result).toEqual({
			ok: false,
			failure: { status: 503, attempts: 3, rateLimited: false, detail: 'Server Error' },
		})
		expect(JSON.stringify(result)).not.toContain('secret-token')
	})

	it('does not retry a rejected token or a used-up rate limit', async () => {
		const bad = githubApi([() => json({ message: 'Bad credentials' }, { status: 401 })])
		expect(await fetchGithubUserInfo({ accessToken: 'tok', fetch: bad.fetchLike })).toEqual({
			ok: false,
			failure: { status: 401, attempts: 1, rateLimited: false, detail: 'Bad credentials' },
		})
		const limited = githubApi([
			() =>
				json(
					{ message: 'API rate limit exceeded' },
					{ status: 403, headers: { 'x-ratelimit-remaining': '0' } },
				),
		])
		expect(await fetchGithubUserInfo({ accessToken: 'tok', fetch: limited.fetchLike })).toEqual({
			ok: false,
			failure: { status: 403, attempts: 1, rateLimited: true, detail: 'API rate limit exceeded' },
		})
	})
})

describe('GitHub sign-in gate', () => {
	beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))
	afterEach(() => vi.unstubAllGlobals())

	const gatedAuth = () =>
		createAuth({
			...env,
			GITHUB_CLIENT_ID: 'test-github-client-id',
			GITHUB_CLIENT_SECRET: 'test-github-client-secret',
			HARE_MODE: 'hosted',
			HARE_LAUNCHED: 'false',
			HARE_ALLOWED_GITHUB_IDS: String(ALLOWED_ID),
		})

	/** Runs the provider's getUserInfo as the callback route does, then redirects as Better Auth would. */
	async function signIn(userResponse: () => Response) {
		vi.stubGlobal('fetch', (input: string) =>
			Promise.resolve(input.endsWith('/user/emails') ? json(emails) : userResponse()),
		)
		const github = gatedAuth().options.socialProviders.github
		const getUserInfo = typeof github === 'function' ? undefined : github?.getUserInfo
		if (!getUserInfo) throw new Error('GitHub is not configured')
		let info: Awaited<ReturnType<typeof getUserInfo>> = null
		const response = await handleAuthRequest({
			invitationId: undefined,
			handler: async () => {
				info = await getUserInfo({ accessToken: 'tok' })
				const location = info ? '/' : '/sign-in?error=unable_to_get_user_info'
				return new Response(null, { status: 302, headers: { location } })
			},
		})
		return { info, location: response.headers.get('location') }
	}

	// Better Auth 1.7 removed `id` from the mapped user; reading it there refused every sign-in.
	it('admits an allowlisted GitHub account', async () => {
		const { info, location } = await signIn(() => json(profile(ALLOWED_ID)))
		expect(info).toMatchObject({ data: { id: ALLOWED_ID }, user: { email: 'octo@example.com' } })
		expect(location).toBe('/')
	})

	it('refuses an account off the allowlist and says so', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const { info, location } = await signIn(() => json(profile(1234)))
		expect(info).toBeNull()
		expect(location).toBe('/sign-in?error=github_not_allowed')
		expect(warn).toHaveBeenCalledWith('GitHub sign-in refused: account not allowed', {
			githubId: 1234,
		})
		warn.mockRestore()
	})

	it('does not log an uninvited account as an error, and still logs an unexplained failure', async () => {
		vi.stubGlobal('fetch', (input: string) =>
			Promise.resolve(input.endsWith('/user/emails') ? json(emails) : json(profile(1234))),
		)
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		const auth = gatedAuth()
		const github = auth.options.socialProviders.github
		const getUserInfo = typeof github === 'function' ? undefined : github?.getUserInfo
		if (!getUserInfo) throw new Error('GitHub is not configured')
		const { logger } = await auth.$context
		await handleAuthRequest({
			invitationId: undefined,
			handler: async () => {
				await getUserInfo({ accessToken: 'tok' })
				// What Better Auth's callback logs when the provider returns no user.
				logger.error('Unable to get user info')
				return new Response(null, { status: 302, headers: { location: '/sign-in' } })
			},
		})
		expect(error).not.toHaveBeenCalled()
		expect(warn).toHaveBeenCalledWith('GitHub sign-in refused: account not allowed', {
			githubId: 1234,
		})
		logger.error('Unable to get user info')
		expect(error).toHaveBeenCalledWith('[Better Auth]: Unable to get user info')
		warn.mockRestore()
		error.mockRestore()
	})

	it('reports a GitHub failure as temporary, with the status in the log', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		const { info, location } = await signIn(() =>
			json({ message: 'Bad credentials' }, { status: 401 }),
		)
		expect(info).toBeNull()
		expect(location).toBe('/sign-in?error=github_unavailable')
		expect(error).toHaveBeenCalledWith(
			'GitHub sign-in failed: could not read the GitHub profile',
			expect.objectContaining({ status: 401, detail: 'Bad credentials' }),
		)
		error.mockRestore()
	})
})

describe('sign-in error wording', () => {
	it('tells a wrong account apart from a temporary failure', () => {
		expect(signInErrorMessage('github_not_allowed')).toContain('has not been invited')
		expect(signInErrorMessage('github_unavailable')).toContain('GitHub did not answer')
		expect(signInErrorMessage('sign_in_check_failed')).toContain('usually temporary')
		expect(signInErrorMessage('unable_to_get_user_info')).toBe(
			'Sign-in did not finish. Please try again.',
		)
	})
})
