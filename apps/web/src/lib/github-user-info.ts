// GitHub profile lookup for sign-in. Better Auth's own getUserInfo returns null for every failure
// and never retries, so a refused sign-in could not be told apart from a GitHub outage. This one
// reports the HTTP status and retries what is worth retrying. It never logs or returns the token.
import type { GithubProfile } from 'better-auth/social-providers'

const GITHUB_API = 'https://api.github.com'
const ATTEMPTS = 3
const ATTEMPT_TIMEOUT_MS = 5000
const BACKOFF_MS = [200, 600]

type GithubEmail = { email: string; primary: boolean; verified: boolean }

export type GithubUserInfo = {
	user: { name: string; email: string | null; image: string; emailVerified: boolean }
	data: GithubProfile
}

export type GithubFailure = {
	/** HTTP status of the last attempt, or null when no response arrived (network error, timeout). */
	status: number | null
	attempts: number
	/** True when GitHub said the token's rate limit is used up. */
	rateLimited: boolean
	/** GitHub's own error message or the network error, cut short. */
	detail: string
}

export type GithubUserInfoResult =
	| { ok: true; info: GithubUserInfo; emailsFailure?: GithubFailure }
	| { ok: false; failure: GithubFailure }

type FetchLike = (input: string, init: RequestInit) => Promise<Response>

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const isRateLimited = (res: Response) =>
	res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')

async function errorDetail(res: Response) {
	const text = await res.text().catch(() => '')
	let message: unknown
	try {
		message = (JSON.parse(text) as { message?: unknown }).message
	} catch {
		// Not JSON (a proxy's HTML error page, say): the raw text is the detail.
	}
	return (typeof message === 'string' ? message : text).slice(0, 200)
}

async function githubGet<T>(options: {
	path: string
	accessToken: string
	fetch: FetchLike
	backoffMs: readonly number[]
}): Promise<{ ok: true; data: T } | { ok: false; failure: GithubFailure }> {
	const { path, accessToken, fetch, backoffMs } = options
	let failure: GithubFailure = { status: null, attempts: 0, rateLimited: false, detail: '' }
	for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
		let retry = true
		try {
			const res = await fetch(`${GITHUB_API}${path}`, {
				headers: {
					accept: 'application/vnd.github+json',
					authorization: `Bearer ${accessToken}`,
					// GitHub answers 403 to a request without a User-Agent.
					'user-agent': 'hare',
				},
				signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
			})
			if (res.ok) return { ok: true, data: await res.json<T>() }
			const rateLimited = isRateLimited(res)
			failure = {
				status: res.status,
				attempts: attempt,
				rateLimited,
				detail: await errorDetail(res),
			}
			// A used-up rate limit resets in minutes, not in a backoff; 4xx will not change either.
			retry = res.status >= 500 || (res.status === 429 && !rateLimited)
		} catch (error) {
			failure = {
				status: null,
				attempts: attempt,
				rateLimited: false,
				detail: (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(
					0,
					200,
				),
			}
		}
		if (!retry || attempt === ATTEMPTS) break
		await sleep(backoffMs[attempt - 1] ?? backoffMs.at(-1) ?? 0)
	}
	return { ok: false, failure }
}

/** Reads the signed-in GitHub user's profile and emails, in the shape Better Auth's provider returns. */
export async function fetchGithubUserInfo(options: {
	accessToken: string
	fetch?: FetchLike
	backoffMs?: readonly number[]
}): Promise<GithubUserInfoResult> {
	const request = {
		accessToken: options.accessToken,
		fetch: options.fetch ?? ((input, init) => fetch(input, init)),
		backoffMs: options.backoffMs ?? BACKOFF_MS,
	}
	const profile = await githubGet<GithubProfile>({ ...request, path: '/user' })
	if (!profile.ok) return profile
	// As upstream: a failed email lookup does not refuse the sign-in, it leaves the email unverified.
	const emails = await githubGet<GithubEmail[]>({ ...request, path: '/user/emails' })
	const list = emails.ok ? emails.data : []
	const data = profile.data
	const email = data.email || (list.find((e) => e.primary) ?? list[0])?.email || null
	return {
		ok: true,
		info: {
			user: {
				name: data.name || data.login || '',
				email,
				image: data.avatar_url,
				emailVerified: list.find((e) => e.email === email)?.verified ?? false,
			},
			data: { ...data, email: email ?? data.email },
		},
		...(emails.ok ? {} : { emailsFailure: emails.failure }),
	}
}
