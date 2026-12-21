// Generation-only Better Auth config: `bun run auth:schema` reads it to write src/auth-schema.ts.
// It must list the same plugins as hare-web's real auth setup (F3, S0): GitHub, organization, admin, jwt,
// oauthProvider.
import { oauthProvider } from '@better-auth/oauth-provider'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin, jwt, organization } from 'better-auth/plugins'

export const auth = betterAuth({
	database: drizzleAdapter({}, { provider: 'sqlite' }),
	socialProviders: { github: { clientId: '', clientSecret: '' } },
	plugins: [
		organization(),
		admin(),
		jwt(),
		oauthProvider({ loginPage: '/sign-in', consentPage: '/sign-in' }),
	],
})
