import { adminClient, organizationClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'

/** Same-origin Better Auth client (mounted at /api/auth). */
export const authClient = createAuthClient({ plugins: [organizationClient(), adminClient()] })
