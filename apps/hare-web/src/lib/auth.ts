// Better Auth for hare-web. Adapted from openmemory apps/api/src/better-auth.ts (factory, drizzle
// adapter on D1, trusted origins, cookie attributes, account linking, jwt()); the organization plugin
// replaces openmemory's workspace tables.
import { createDb, schema } from '@hare/data'
import { ledgerEntries, orgBilling } from '@hare/data/schema'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import { type BetterAuthOptions, betterAuth } from 'better-auth/minimal'
import { admin, jwt, organization } from 'better-auth/plugins'
import { github } from 'better-auth/social-providers'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { eq } from 'drizzle-orm'

export type AuthEnv = Cloudflare.Env

export const AUTH_BASE_PATH = '/api/auth'

const list = (value: string | undefined) =>
	(value ?? '')
		.split(',')
		.map((v) => v.trim())
		.filter(Boolean)

/** Sign-up is closed until billing lands: only allowlisted GitHub accounts get in. */
export function isAllowedGithubId(env: AuthEnv, githubId: string | number) {
	return list(env.HARE_ALLOWED_GITHUB_IDS).includes(String(githubId))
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
								return info && isAllowedGithubId(env, info.user.id) ? info : null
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
