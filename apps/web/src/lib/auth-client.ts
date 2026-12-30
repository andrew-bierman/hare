import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { adminClient, magicLinkClient, organizationClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'

/**
 * Same-origin Better Auth client (mounted at /api/auth). `oauthProviderClient` carries the signed
 * authorization query from /sign-in into the GitHub sign-in, so the native app's flow resumes after it.
 */
export const authClient = createAuthClient({
	plugins: [organizationClient(), adminClient(), magicLinkClient(), oauthProviderClient()],
})
