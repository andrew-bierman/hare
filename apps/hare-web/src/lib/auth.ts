// Better Auth for hare-web. Adapted from openmemory apps/api/src/better-auth.ts (factory, drizzle
// adapter on D1, trusted origins, cookie attributes, account linking, jwt()); the organization plugin
// replaces openmemory's workspace tables.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createDb, schema } from '@hare/data'
import { account, invitation } from '@hare/data/auth-schema'
import { ledgerEntries, orgBilling } from '@hare/data/schema'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import { type BetterAuthOptions, betterAuth } from 'better-auth/minimal'
import { admin, jwt, organization } from 'better-auth/plugins'
import { github } from 'better-auth/social-providers'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { and, eq, gt } from 'drizzle-orm'

export type AuthEnv = Cloudflare.Env

export const AUTH_BASE_PATH = '/api/auth'
export const INVITE_COOKIE = 'hare_invite'

const inviteContext = new AsyncLocalStorage<string | undefined>()

/** Runs an auth handler with the request's invite id available to GitHub sign-in checks. */
export function withInviteContext<T>(invitationId: string | undefined, fn: () => T): T {
	return inviteContext.run(invitationId, fn)
}

const list = (value: string | undefined) =>
	(value ?? '')
		.split(',')
		.map((v) => v.trim())
		.filter(Boolean)

/** Sign-up is closed until billing lands: only allowlisted GitHub accounts get in. */
export function isAllowedGithubId(env: AuthEnv, githubId: string | number) {
	return list(env.HARE_ALLOWED_GITHUB_IDS).includes(String(githubId))
}

/**
 * Whether a GitHub account may sign in: allowlisted, returning user who already has a GitHub
 * account row, or holding a valid, unexpired pending invite.
 */
export async function canSignInWithGithub(options: {
	env: AuthEnv
	githubId: string | number
	invitationId?: string | null
}) {
	if (isAllowedGithubId(options.env, options.githubId)) return true
	const db = createDb(options.env.DB)
	const [existing] = await db
		.select({ id: account.id })
		.from(account)
		.where(and(eq(account.providerId, 'github'), eq(account.accountId, String(options.githubId))))
		.limit(1)
	if (existing) return true
	if (!options.invitationId) return false
	const [invite] = await db
		.select({ id: invitation.id })
		.from(invitation)
		.where(
			and(
				eq(invitation.id, options.invitationId),
				eq(invitation.status, 'pending'),
				gt(invitation.expiresAt, new Date()),
			),
		)
		.limit(1)
	return Boolean(invite)
}

export function createAuth(env: AuthEnv) {
	const secret = env.BETTER_AUTH_SECRET?.trim()
	if (!secret) throw new Error('BETTER_AUTH_SECRET is not configured')
	const baseURL = env.BETTER_AUTH_URL?.replace(/\/+$/, '')
	const db = createDb(env.DB)
	const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret } = env

	const createPersonalOrg = async (user: { id: string; name: string }) => {
		await auth.api.createOrganization({
			body: {
				userId: user.id,
				name: user.name || 'Personal',
				slug: `personal-${user.id.toLowerCase()}`,
				metadata: { personal: true },
			},
		})
	}

	const auth = betterAuth({
		appName: 'Hare',
		basePath: AUTH_BASE_PATH,
		baseURL,
		secret,
		trustedOrigins: baseURL ? [baseURL] : [],
		database: drizzleAdapter(db, { provider: 'sqlite', schema, transaction: false }),
		emailAndPassword: { enabled: false },
		account: {
			accountLinking: {
				enabled: true,
				disableImplicitLinking: true,
				requireLocalEmailVerified: true,
				allowDifferentEmails: false,
				trustedProviders: [],
			},
		},
		socialProviders:
			clientId && clientSecret
				? {
						github: {
							clientId,
							clientSecret,
							// Returning null refuses the sign-in before any user or session is written.
							getUserInfo: async (token) => {
								const info = await github({ clientId, clientSecret }).getUserInfo(token)
								if (!info) return null
								const allowed = await canSignInWithGithub({
									env,
									githubId: info.user.id,
									invitationId: inviteContext.getStore(),
								})
								return allowed ? info : null
							},
						},
					}
				: {},
		advanced: {
			defaultCookieAttributes: {
				sameSite: 'lax',
				secure: baseURL?.startsWith('https://') ?? true,
			},
		},
		databaseHooks: {
			user: {
				create: {
					// Every user gets a personal org; afterCreateOrganization adds its billing row.
					after: (user) => createPersonalOrg(user),
				},
			},
			session: {
				create: {
					// Land a new session in the user's oldest org. D1 has no transactions, so a user whose
					// personal org failed to create at sign-up gets it here instead of a dead end.
					before: async (session) => {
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
					},
				},
			}),
			admin({ adminUserIds: list(env.HARE_ADMIN_USER_IDS) }),
			jwt(),
			tanstackStartCookies(),
		],
	} satisfies BetterAuthOptions)
	return auth
}

export type Auth = ReturnType<typeof createAuth>
