// Better Auth for hare-web. Adapted from openmemory apps/api/src/better-auth.ts (factory, drizzle
// adapter on D1, trusted origins, cookie attributes, account linking, jwt()); the organization plugin
// replaces openmemory's workspace tables.
import { AsyncLocalStorage } from 'node:async_hooks'
import { getOAuthProviderState, oauthProvider } from '@better-auth/oauth-provider'
import { MCP_SCOPES, promoteSuccessor } from '@hare/core'
import {
	createDb,
	isAccountClosing,
	isEmailClosing,
	type Db,
	listForDestruction,
	listMemberThreads,
	organizationThreads,
	schema,
} from '@hare/data'
import { member, oauthClient, session } from '@hare/data/auth-schema'
import { appleTokens, ledgerEntries, orgBilling } from '@hare/data/schema'
import { ACCOUNT_CLOSING_MESSAGE, isSelfHosted } from '@hare/kit'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api'
import { type BetterAuthOptions, betterAuth } from 'better-auth/minimal'
import { admin, jwt, organization } from 'better-auth/plugins'
import { apple } from 'better-auth/social-providers'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { and, asc, count, eq, isNull, notExists, or, sql } from 'drizzle-orm'
import { decodeJwt } from 'jose'
import { createAppleClientSecret } from './apple-client-secret'
import { endUnlinkedAppleAccess, exchangeAppleAppCode, logAppleFailure } from './apple-tokens'
import { emailSignIn, type WaitUntil } from './email-sign-in'
import { fetchGithubUserInfo } from './github-user-info'

export type AuthEnv = Cloudflare.Env

/**
 * The native app's OAuth client (§6b): public, PKCE required, first party so it skips consent. It is
 * written on first use rather than in a migration, which may only change the schema.
 */
export const NATIVE_CLIENT = {
	clientId: 'hare-apple',
	redirectUri: 'hare://oauth/callback',
	scopes: ['openid', 'profile', 'email', 'offline_access'],
} as const

/** The audience (`resource`) of access tokens for `/api/v1`. */
export const apiAudience = (baseURL: string) => `${baseURL}/api/v1`

/** The audience (`resource`) of access tokens for `/mcp` (RFC 8707 binding). */
export const mcpAudience = (baseURL: string) => `${baseURL}/mcp`

/** All OAuth scopes accepted by the authorization server (native OIDC + MCP scopes). */
const ALL_OAUTH_SCOPES = [...NATIVE_CLIENT.scopes, ...MCP_SCOPES] as const

/** Plain helper for checking whether a user row holds platform-admin privileges. */
function isPlatformAdminUser(options: {
	userId: string
	role?: string | null
	adminUserIds: readonly string[]
}): boolean {
	if (options.adminUserIds.includes(options.userId)) return true
	const roles = (options.role ?? '')
		.split(',')
		.map((r) => r.trim())
		.filter(Boolean)
	return roles.includes('admin')
}

let nativeClientReady: Promise<unknown> | undefined
let nativeClientSettled = false
/** Inserts the native client row if it is missing; idempotent, once per isolate.
 *
 * Same Workers rule as `getAuth`: a promise created by a request that ended before it
 * settled can never settle, so only reuse the cached insert once it has settled; an
 * unsettled one is re-run (the insert is `onConflictDoNothing`, so a duplicate is a no-op).
 */
function ensureNativeClient(db: Db) {
	if (nativeClientReady && nativeClientSettled) return nativeClientReady
	const run = db
		.insert(oauthClient)
		.values({
			id: NATIVE_CLIENT.clientId,
			clientId: NATIVE_CLIENT.clientId,
			name: 'Hare for iPhone, iPad and Mac',
			applicationType: 'native',
			tokenEndpointAuthMethod: 'none',
			redirectUris: [NATIVE_CLIENT.redirectUri],
			grantTypes: ['authorization_code', 'refresh_token'],
			responseTypes: ['code'],
			scopes: [...NATIVE_CLIENT.scopes],
			requirePKCE: true,
			skipConsent: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})
		.onConflictDoNothing()
	nativeClientReady = run
	nativeClientSettled = false
	run.then(
		() => {
			nativeClientSettled = true
		},
		() => {
			if (nativeClientReady === run) nativeClientReady = undefined
		},
	)
	return run
}

/** The session behind a verification value that is an OAuth authorization code, else undefined. */
function authorizationCodeSessionId(value: string): string | undefined {
	try {
		const parsed = JSON.parse(value) as { type?: string; sessionId?: string } | null
		return parsed?.type === 'authorization_code' ? parsed.sessionId : undefined
	} catch {
		// Other verification values are not JSON.
		return undefined
	}
}

/** All an administrator signed in as someone may call: reads, and ending the impersonation. */
const ALLOWED_WHILE_IMPERSONATING = new Set([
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

const AUTH_BASE_PATH = '/api/auth'
export const INVITE_COOKIE = 'hare_invite'

/**
 * Why a GitHub sign-in was refused, as the sign-in page's `?error=` value. Better Auth reports every
 * refusal as `unable_to_get_user_info`, which cannot tell a wrong account from a GitHub outage.
 */
export type SignInFailure =
	'account_closing' | 'github_not_allowed' | 'github_unavailable' | 'sign_in_check_failed'

const signInContext = new AsyncLocalStorage<{ invitationId?: string; failure?: SignInFailure }>()

/** Runs an auth handler with the request's invite id available to social sign-in checks. */
export function withInviteContext<T>(invitationId: string | undefined, fn: () => T): T {
	return signInContext.run({ invitationId }, fn)
}

/**
 * Runs Better Auth for one request. When a social sign-in was refused, the redirect back to the
 * sign-in page carries the precise reason instead of Better Auth's catch-all code.
 */
export async function handleAuthRequest(options: {
	invitationId: string | undefined
	handler: () => Promise<Response>
	/** Set for a browser navigation, which a refused session would leave on a page of JSON. */
	navigation?: Request
}) {
	const store: { invitationId?: string; failure?: SignInFailure } = {
		invitationId: options.invitationId,
	}
	const response = await signInContext.run(store, options.handler)
	if (store.failure === 'account_closing' && options.navigation)
		return Response.redirect(
			new URL('/sign-in?error=account_closing', options.navigation.url).href,
			302,
		)
	const location = response.headers.get('location')
	if (!store.failure || !location) return response
	const marker = 'error=unable_to_get_user_info'
	if (!location.includes(marker)) return response
	const headers = new Headers(response.headers)
	headers.set('location', location.replace(marker, `error=${store.failure}`))
	return new Response(null, { status: response.status, headers })
}

function refuseSignIn(failure: SignInFailure) {
	const store = signInContext.getStore()
	if (store) store.failure = failure
	return null
}

const list = (value: string | undefined) =>
	(value ?? '')
		.split(',')
		.map((v) => v.trim())
		.filter(Boolean)

/** Whether public sign-up and launch pricing are enabled (`HARE_LAUNCHED === 'true'`). */
export function isLaunched(env: Pick<AuthEnv, 'HARE_LAUNCHED'>) {
	return env.HARE_LAUNCHED?.trim() === 'true'
}

/** Sign-up is closed until billing lands: only allowlisted GitHub accounts get in. */
export function isAllowedGithubId(env: AuthEnv, githubId: string | number) {
	return list(env.HARE_ALLOWED_GITHUB_IDS).includes(String(githubId))
}

/** Whether a social account may sign in (self-host, launched, allowlist, existing account, invite). */
export async function canSignInWithProvider(options: {
	env: AuthEnv
	providerId: 'github' | 'apple'
	accountId: string | number
	invitationId?: string | null
}) {
	const { env, providerId, accountId, invitationId } = options
	if (isSelfHosted(env.HARE_MODE) || isLaunched(env)) return true
	if (providerId === 'github' && isAllowedGithubId(env, accountId)) return true
	const db = createDb(env.DB)
	const existing = await db.query.account.findFirst({
		columns: { id: true },
		where: (a, { and, eq }) =>
			and(eq(a.providerId, providerId), eq(a.accountId, String(accountId))),
	})
	if (existing) return true
	if (!invitationId) return false
	const invite = await db.query.invitation.findFirst({
		columns: { id: true },
		where: (i, { and, eq, gt }) =>
			and(eq(i.id, invitationId), eq(i.status, 'pending'), gt(i.expiresAt, new Date())),
	})
	return Boolean(invite)
}

export function canSignInWithGithub(options: {
	env: AuthEnv
	githubId: string | number
	invitationId?: string | null
}) {
	const { githubId, ...rest } = options
	return canSignInWithProvider({ ...rest, providerId: 'github', accountId: githubId })
}

export function canSignInWithApple(options: {
	env: AuthEnv
	appleId: string | number
	invitationId?: string | null
}) {
	const { appleId, ...rest } = options
	return canSignInWithProvider({ ...rest, providerId: 'apple', accountId: appleId })
}

/** The organization endpoints that change or end a membership (deleting an org ends everyone's). */
const MEMBERSHIP_PATHS = new Set([
	'/organization/update-member-role',
	'/organization/remove-member',
	'/organization/leave',
	'/organization/delete',
])

/** Those that end one person's. */
const ENDING_PATHS = new Set(['/organization/remove-member', '/organization/leave'])

/**
 * Moves sessions whose active org is `organizationId`, but whose user has left it, to the user's oldest
 * org, as a new session starts. Better Auth has already cleared it on the leaver's own session,
 * `requestSessionId`. Someone left with no org at all gets a new personal one first.
 */
async function moveSessionsOffOrg(options: {
	db: Db
	organizationId: string
	requestSessionId: string | undefined
	createPersonalOrg: (user: { id: string; name: string }) => Promise<void>
}) {
	const { db, organizationId, requestSessionId, createPersonalOrg } = options
	const onOrg = eq(session.activeOrganizationId, organizationId)
	const oldestOrg = db
		.select({ id: member.organizationId })
		.from(member)
		.where(eq(member.userId, session.userId))
		.orderBy(asc(member.createdAt))
		.limit(1)
	const membership = db
		.select({ id: member.id })
		.from(member)
		.where(and(eq(member.organizationId, organizationId), eq(member.userId, session.userId)))
	const toMove = and(
		requestSessionId
			? or(onOrg, and(eq(session.id, requestSessionId), isNull(session.activeOrganizationId)))
			: onOrg,
		notExists(membership),
	)
	const withoutOrg = await db
		.selectDistinct({ id: schema.user.id, name: schema.user.name })
		.from(session)
		.innerJoin(schema.user, eq(schema.user.id, session.userId))
		.where(and(toMove, notExists(oldestOrg)))
	await Promise.all(withoutOrg.map((user) => createPersonalOrg(user)))
	await db
		.update(session)
		.set({ activeOrganizationId: sql`${oldestOrg}` })
		.where(toMove)
}

/** A member holds exactly one role; Better Auth would also store a list ("admin,member"), which nothing reads. */
function requireSingleRole(role: string) {
	if (role !== 'owner' && role !== 'admin' && role !== 'member')
		throw new APIError('BAD_REQUEST', { message: 'A member has one role: owner, admin or member.' })
}

export function createAuth(env: AuthEnv, options: { waitUntil?: WaitUntil } = {}) {
	const secret = env.BETTER_AUTH_SECRET?.trim()
	if (!secret) throw new Error('BETTER_AUTH_SECRET is not configured')
	const baseURL = env.BETTER_AUTH_URL?.replace(/\/+$/, '')
	const db = createDb(env.DB)
	const selfHosted = isSelfHosted(env.HARE_MODE)
	const adminUserIds = list(env.HARE_ADMIN_USER_IDS)
	const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret } = env
	const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {}
	if (clientId && clientSecret) {
		socialProviders.github = {
			clientId,
			clientSecret,
			// Returning null refuses the sign-in before any user or session is written.
			getUserInfo: async (token) => {
				if (!token.accessToken) {
					console.error('GitHub sign-in failed: the token exchange returned no access token')
					return refuseSignIn('github_unavailable')
				}
				const result = await fetchGithubUserInfo({ accessToken: token.accessToken })
				if (!result.ok) {
					console.error('GitHub sign-in failed: could not read the GitHub profile', result.failure)
					return refuseSignIn('github_unavailable')
				}
				if (result.emailsFailure)
					console.warn('GitHub sign-in: could not read the email list', result.emailsFailure)
				// The GitHub id is on the raw profile; Better Auth 1.7 dropped it from the mapped user.
				const githubId = result.info.data.id
				if (!githubId) {
					console.error('GitHub sign-in failed: the GitHub profile has no id')
					return refuseSignIn('github_unavailable')
				}
				let allowed: boolean
				try {
					allowed = await canSignInWithGithub({
						env,
						githubId,
						invitationId: signInContext.getStore()?.invitationId,
					})
				} catch (error) {
					console.error('GitHub sign-in failed: the allow check threw', { githubId, error })
					return refuseSignIn('sign_in_check_failed')
				}
				if (!allowed) {
					console.warn('GitHub sign-in refused: account not allowed', { githubId })
					return refuseSignIn('github_not_allowed')
				}
				return result.info
			},
		}
	}
	const appleClientId = env.APPLE_CLIENT_ID?.trim()
	const appleStaticSecret = env.APPLE_CLIENT_SECRET?.trim()
	const appleTeamId = env.APPLE_TEAM_ID?.trim()
	const appleKeyId = env.APPLE_KEY_ID?.trim()
	const applePrivateKey = env.APPLE_PRIVATE_KEY?.trim()
	const appleBundleId = env.APPLE_APP_BUNDLE_IDENTIFIER?.trim()
	// The native app signs in with an ID token issued to its bundle id, which needs no client secret.
	// Web OAuth needs the Services ID and a secret as well.
	if (appleClientId || appleBundleId) {
		// Prefer an explicit secret; otherwise derive the ES256 client-secret JWT from the .p8 key.
		const appleClientSecret =
			appleStaticSecret ||
			(appleClientId && appleTeamId && appleKeyId && applePrivateKey
				? createAppleClientSecret({
						clientId: appleClientId,
						teamId: appleTeamId,
						keyId: appleKeyId,
						privateKey: applePrivateKey,
					})
				: undefined)
		const appleWeb =
			appleClientId && appleClientSecret
				? { clientId: appleClientId, clientSecret: appleClientSecret }
				: undefined
		const appleClient = appleWeb ?? (appleBundleId ? { clientId: appleBundleId } : undefined)
		if (appleClient) {
			const appleAudiences = [appleClient.clientId, appleBundleId].filter(
				(value, index, all): value is string => Boolean(value) && all.indexOf(value) === index,
			)
			const appleProviderOptions = {
				...appleClient,
				...(appleBundleId ? { appBundleIdentifier: appleBundleId } : {}),
				// Better Auth defaults idToken.audience to appBundleIdentifier alone when set; include
				// clientId too so both native bundle-id tokens and web Services-ID tokens verify.
				...(appleAudiences.length > 1 ? { audience: appleAudiences } : {}),
			}
			socialProviders.apple = {
				...appleProviderOptions,
				getUserInfo: async (token) => {
					const info = await apple(appleProviderOptions).getUserInfo(token)
					if (!info?.user || !info.data?.sub) return null
					const allowed = await canSignInWithApple({
						env,
						appleId: info.data.sub,
						invitationId: signInContext.getStore()?.invitationId,
					})
					return allowed ? info : null
				},
			}
		}
	}

	const personalOrgsInFlight = new Map<string, Promise<void>>()
	const createPersonalOrg = async (user: { id: string; name: string }) => {
		const existing = personalOrgsInFlight.get(user.id)
		if (existing) return existing
		const run = (async () => {
			const slug = `personal-${user.id.toLowerCase()}`
			const create = (orgSlug: string) =>
				auth.api.createOrganization({
					body: {
						userId: user.id,
						name: user.name || 'Personal',
						slug: orgSlug,
						metadata: { personal: true },
					},
				})
			try {
				await create(slug)
			} catch (error) {
				if (
					error instanceof APIError &&
					error.body &&
					'code' in error.body &&
					error.body.code === 'ORGANIZATION_ALREADY_EXISTS'
				) {
					// They may have handed their personal org to someone else and left it.
					const membership = await db.query.member.findFirst({
						columns: { id: true },
						where: (m, { eq }) => eq(m.userId, user.id),
					})
					if (!membership) await create(`${slug}-${crypto.randomUUID().slice(0, 8)}`)
					return
				}
				throw error
			} finally {
				personalOrgsInFlight.delete(user.id)
			}
		})()
		personalOrgsInFlight.set(user.id, run)
		return run
	}

	/**
	 * Records that the app may use this person's Apple Account, then the token that can end it, for when the
	 * account is deleted. `identityToken` has been verified by the sign-in, which never fails over this.
	 */
	const keepAppleAppAccess = async (input: {
		userId: string
		identityToken: string
		code: string | undefined
	}) => {
		try {
			const appleId = decodeJwt(input.identityToken).sub
			if (!appleId) return
			const row = { userId: input.userId, appleId, client: 'app' as const }
			await db.insert(appleTokens).values(row).onConflictDoNothing()
			const refreshToken =
				input.code && (await exchangeAppleAppCode({ env, code: input.code, appleId }))
			if (!refreshToken) return
			await db
				.insert(appleTokens)
				.values({ ...row, refreshToken })
				.onConflictDoUpdate({
					target: [appleTokens.userId, appleTokens.appleId, appleTokens.client],
					set: { refreshToken, updatedAt: new Date() },
				})
		} catch (error) {
			logAppleFailure('Could not keep the Apple token of an app sign-in', error)
		}
	}

	const auth = betterAuth({
		appName: 'Hare',
		basePath: AUTH_BASE_PATH,
		// An account is deleted only by `deleteAccount`: the admin route would remove the user's own rows and
		// leave their organizations, chats and Apple access behind.
		disabledPaths: ['/admin/remove-user'],
		baseURL,
		secret,
		trustedOrigins: baseURL ? [baseURL] : [],
		logger: {
			log: (level, message, ...args) => {
				// Hare has logged why it refused the sign-in, at the level the reason deserves. Better Auth's
				// line for it is always an error, which made an uninvited account look like an outage.
				if (message === 'Unable to get user info' && signInContext.getStore()?.failure) return
				const line = `[Better Auth]: ${message}`
				if (level === 'error') console.error(line, ...args)
				else console.warn(line, ...args)
			},
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				if (ctx.path.startsWith('/oauth2/')) await ensureNativeClient(db)
				// Looking is what impersonation is for. Anything else may hand out a credential, leave a way in or
				// change the account for good, so it is refused, and so is whatever is added later.
				if (!ALLOWED_WHILE_IMPERSONATING.has(ctx.path)) {
					const current = await getSessionFromCtx(ctx)
					if ((current?.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy)
						throw new APIError('FORBIDDEN', {
							error: 'access_denied',
							message: 'This cannot be done while signed in as someone else.',
						})
				}
				if (ctx.path === '/oauth2/token' && baseURL) {
					const body = ctx.body as
						| {
								client_id?: string
								resource?: string | string[]
						  }
						| undefined
					let clientId = typeof body?.client_id === 'string' ? body.client_id : undefined
					if (!clientId) {
						const authHeader = ctx.headers?.get('authorization') ?? ''
						const basicMatch = /^Basic\s+(\S+)$/i.exec(authHeader)
						if (basicMatch?.[1]) {
							try {
								const decoded = atob(basicMatch[1])
								const colon = decoded.indexOf(':')
								clientId = decodeURIComponent(colon >= 0 ? decoded.slice(0, colon) : decoded)
							} catch {
								clientId = undefined
							}
						}
					}
					const rawResources =
						typeof body?.resource === 'string'
							? [body.resource]
							: Array.isArray(body?.resource)
								? body.resource
								: []
					const normalizedBase = baseURL.replace(/\/+$/, '')
					const normalizedApiAud = apiAudience(normalizedBase)
					const normalizedMcpAud = mcpAudience(normalizedBase)
					const requestedNormalized = rawResources.map((r) => r.replace(/\/+$/, ''))
					if (
						clientId !== NATIVE_CLIENT.clientId &&
						requestedNormalized.includes(normalizedApiAud)
					) {
						throw new APIError('BAD_REQUEST', {
							error: 'invalid_target',
							error_description: 'This client cannot request an access token for /api/v1.',
						})
					}
					if (
						clientId === NATIVE_CLIENT.clientId &&
						requestedNormalized.includes(normalizedMcpAud)
					) {
						throw new APIError('BAD_REQUEST', {
							error: 'invalid_target',
							error_description: 'The native client cannot request an access token for /mcp.',
						})
					}
				}
				if (ctx.path === '/oauth2/consent' || ctx.path === '/oauth2/update-consent') {
					const body = ctx.body as
						| {
								accept?: boolean
								scope?: string
								oauth_query?: string
								update?: { scopes?: string[] }
						  }
						| undefined
					if (ctx.path === '/oauth2/consent' && body?.accept !== true) return
					const parseScopes = (raw: string | null | undefined) =>
						(raw ?? '').split(/\s+/).filter(Boolean)
					let scopesFromBody: string[]
					if (ctx.path === '/oauth2/update-consent') {
						scopesFromBody = body?.update?.scopes ?? []
					} else if (typeof body?.scope === 'string' && body.scope.trim()) {
						scopesFromBody = parseScopes(body.scope)
					} else if (typeof body?.oauth_query === 'string' && body.oauth_query.trim()) {
						scopesFromBody = parseScopes(new URLSearchParams(body.oauth_query).get('scope'))
					} else {
						const oauthState = await getOAuthProviderState()
						scopesFromBody = parseScopes(
							oauthState?.query ? new URLSearchParams(oauthState.query).get('scope') : null,
						)
					}
					if (scopesFromBody.includes('hare:admin')) {
						const session = await auth.api.getSession({ headers: ctx.headers ?? new Headers() })
						const allowed =
							session &&
							isPlatformAdminUser({
								userId: session.user.id,
								role: (session.user as { role?: string | null }).role,
								adminUserIds,
							})
						if (!allowed) {
							throw new APIError('FORBIDDEN', {
								error: 'insufficient_scope',
								message: 'The hare:admin scope can only be granted to platform admins.',
							})
						}
					}
				}
			}),
			after: createAuthMiddleware(async (ctx) => {
				// An invite link's id is all it takes to join, so Better Auth's endpoints give an administrator
				// looking none. Hare's own member list still does (#1322).
				if (ctx.path === '/organization/get-full-organization') {
					const current = await getSessionFromCtx(ctx)
					if (
						(current?.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy
					) {
						const found = ctx.context.returned
						if (found && !isAPIError(found))
							return ctx.json({ ...(found as Record<string, unknown>), invitations: [] })
					}
				}
				if (ctx.path === '/sign-in/social' && !(ctx.context.returned instanceof APIError)) {
					const { provider, idToken, additionalData } = (ctx.body ?? {}) as {
						provider?: string
						idToken?: { token?: string }
						additionalData?: { authorizationCode?: unknown }
					}
					const code = additionalData?.authorizationCode
					const userId = ctx.context.newSession?.user.id
					if (provider === 'apple' && idToken?.token && userId) {
						const keeping = keepAppleAppAccess({
							userId,
							identityToken: idToken.token,
							code: typeof code === 'string' ? code : undefined,
						})
						if (options.waitUntil) options.waitUntil(keeping)
						else await keeping
					}
					return
				}
				if (!MEMBERSHIP_PATHS.has(ctx.path) || ctx.context.returned instanceof APIError) return
				const returned = (ctx.context.returned ?? {}) as {
					organizationId?: string
					userId?: string
					member?: { organizationId?: string; userId?: string }
				}
				const { organizationId, member: removed } = returned
				const orgId =
					(ctx.body as { organizationId?: string } | undefined)?.organizationId ||
					removed?.organizationId ||
					organizationId
				if (!orgId) return
				// Leaving answers with the membership itself, removing with it under `member`.
				const leaverId = removed?.userId ?? returned.userId
				if (ENDING_PATHS.has(ctx.path) && leaverId)
					await listMemberThreads(db, { organizationId: orgId, userId: leaverId })
				// Better Auth counts the owners before it writes, so two owners stepping down at once both pass.
				await promoteSuccessor(db, orgId)
				const current = await auth.api.getSession({ headers: ctx.headers ?? new Headers() })
				await moveSessionsOffOrg({
					db,
					organizationId: orgId,
					requestSessionId: current?.session.id,
					createPersonalOrg,
				})
			}),
		},
		database: drizzleAdapter(db, { provider: 'sqlite', schema, transaction: false }),
		emailAndPassword: { enabled: selfHosted },
		account: {
			accountLinking: {
				enabled: true,
				disableImplicitLinking: true,
				requireLocalEmailVerified: true,
				allowDifferentEmails: true,
				trustedProviders: ['github', 'apple'],
			},
		},
		socialProviders,
		advanced: {
			defaultCookieAttributes: {
				sameSite: 'lax',
				secure: baseURL?.startsWith('https://') ?? true,
			},
		},
		databaseHooks: {
			// Every OAuth authorization code is stored here, however the authorization was reached. A token
			// outlives the session it came from, so an administrator signed in as someone gets none.
			verification: {
				create: {
					before: async ({ value }) => {
						const sessionId = authorizationCodeSessionId(value)
						if (!sessionId) return
						const [from] = await db
							.select({ impersonatedBy: session.impersonatedBy })
							.from(session)
							.where(eq(session.id, sessionId))
						if (from?.impersonatedBy) {
							throw new APIError('FORBIDDEN', {
								error: 'access_denied',
								message: 'Apps cannot be connected while signed in as someone else.',
							})
						}
					},
				},
			},
			account: {
				delete: {
					after: async (unlinked) => {
						if (unlinked.providerId !== 'apple') return
						const revoking = endUnlinkedAppleAccess({ db, env, unlinked })
						if (options.waitUntil) options.waitUntil(revoking)
						else await revoking
					},
				},
			},
			user: {
				create: {
					// In self-host mode with no HARE_ADMIN_USER_IDS configured, the first user created becomes admin.
					before: async (user) => {
						if (selfHosted && adminUserIds.length === 0) {
							const [existing] = await db.select({ total: count() }).from(schema.user)
							if (Number(existing?.total ?? 0) === 0) {
								return { data: { ...user, role: 'admin' } }
							}
						}
						return { data: user }
					},
					// Every user gets a personal org; afterCreateOrganization adds its billing row.
					after: (user) => createPersonalOrg(user),
				},
			},
			session: {
				create: {
					// A deletion can be recorded between the check below and the insert it let through.
					after: async (created) => {
						if (await isAccountClosing(db, created.userId))
							await db.delete(session).where(eq(session.id, created.id))
					},
					// Land a new session in the user's oldest org. D1 has no transactions, so a user whose
					// personal org failed to create at sign-up gets it here instead of a dead end.
					before: async (session) => {
						// Every way of signing in ends here.
						if (await isAccountClosing(db, session.userId)) {
							const store = signInContext.getStore()
							if (store) store.failure = 'account_closing'
							throw new APIError('FORBIDDEN', {
								code: 'ACCOUNT_CLOSING',
								message: ACCOUNT_CLOSING_MESSAGE,
							})
						}
						const oldestMembership = () =>
							db.query.member.findFirst({
								where: (m, { eq }) => eq(m.userId, session.userId),
								orderBy: (m, { asc }) => asc(m.createdAt),
							})
						let first = await oldestMembership()
						if (!first) {
							const user = await db.query.user.findFirst({
								where: (u, { eq }) => eq(u.id, session.userId),
							})
							if (user) await createPersonalOrg(user)
							first = await oldestMembership()
						}
						return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } }
					},
				},
			},
		},
		plugins: [
			organization({
				organizationHooks: {
					beforeCreateInvitation: async ({ invitation }) => {
						requireSingleRole(invitation.role)
						if (await isEmailClosing(db, invitation.email))
							throw new APIError('FORBIDDEN', {
								message: 'This email cannot be invited right now.',
							})
					},
					beforeUpdateMemberRole: async ({ newRole }) => requireSingleRole(newRole),
					afterCreateOrganization: async ({ organization }) => {
						await db
							.insert(orgBilling)
							.values({ organizationId: organization.id })
							.onConflictDoNothing()
					},
					// An org with money history is suspended (org_billing.status), never hard-deleted.
					beforeDeleteOrganization: async ({ organization }) => {
						const entry = await db
							.select({ id: ledgerEntries.id })
							.from(ledgerEntries)
							.where(eq(ledgerEntries.organizationId, organization.id))
							.limit(1)
						if (entry.length > 0)
							throw new APIError('FORBIDDEN', {
								message:
									'This organization has billing history; suspend it instead of deleting it.',
							})
						// Its agents cascade away; the hourly cron then destroys the threads listed here.
						await listForDestruction(
							db,
							await organizationThreads(db, { organizationId: organization.id }),
						)
					},
				},
			}),
			admin({ adminUserIds }),
			emailSignIn({ env, launched: isLaunched(env), waitUntil: options.waitUntil }),
			// No JWT beside the session: nothing reads it, and `/token` is the way to ask for one.
			jwt({ disableSettingJwtHeader: true }),
			// Native app (S0) and MCP clients (K2 slice 2): authorization code + PKCE, JWT access tokens
			// bound to `resource` (RFC 8707): `/api/v1` for native, `/mcp` for MCP.
			oauthProvider({
				loginPage: '/sign-in',
				consentPage: '/oauth/consent',
				scopes: [...ALL_OAUTH_SCOPES],
				validAudiences: baseURL ? [apiAudience(baseURL), mcpAudience(baseURL)] : [],
				resources: baseURL ? [apiAudience(baseURL), mcpAudience(baseURL)] : [],
				enforcePerClientResources: false,
				cachedTrustedClients: new Set([NATIVE_CLIENT.clientId]),
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultApplicationType: 'infer',
				clientRegistrationDefaultScopes: ['hare:read', 'offline_access'],
				clientRegistrationAllowedScopes: [
					'hare:read',
					'hare:write',
					'hare:admin',
					'offline_access',
				],
				accessTokenExpiresIn: 60 * 60,
				refreshTokenExpiresIn: 60 * 60 * 24 * 90,
				refreshTokenReuseInterval: 30,
				// Nobody manages privileged/skip-consent clients over HTTP: without this, any signed-in
				// user could create a client that skips consent and phish other users' tokens with it.
				clientPrivileges: () => false,
				postLogin: {
					page: '/oauth/consent',
					shouldRedirect: ({ session }) => !session.activeOrganizationId,
					consentReferenceId: ({ user: u, session, scopes }) => {
						if (scopes.includes('hare:admin')) {
							const allowed = isPlatformAdminUser({
								userId: u.id,
								role: (u as { role?: string | null }).role,
								adminUserIds,
							})
							if (!allowed) {
								throw new APIError('FORBIDDEN', {
									error: 'insufficient_scope',
									message: 'The hare:admin scope can only be granted to platform admins.',
								})
							}
						}
						const isMcp = scopes.some((s) => s.startsWith('hare:'))
						if (!isMcp) return undefined
						if (typeof session.activeOrganizationId !== 'string' || !session.activeOrganizationId) {
							throw new APIError('BAD_REQUEST', {
								error: 'invalid_request',
								message: 'Select an organization before authorizing an MCP client.',
							})
						}
						return session.activeOrganizationId
					},
				},
				customAccessTokenClaims: ({ referenceId }) => {
					if (!referenceId) return {}
					return { org_id: referenceId }
				},
				silenceWarnings: { oauthAuthServerConfig: true, openidConfig: true },
			}),
			tanstackStartCookies(),
		],
	} satisfies BetterAuthOptions)
	return auth
}

export type Auth = ReturnType<typeof createAuth>
