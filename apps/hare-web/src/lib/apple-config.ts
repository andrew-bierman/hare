/** Server-side Apple sign-in env, kept local until env.d.ts is regenerated with these secrets. */
export interface AppleConfigEnv {
	APPLE_CLIENT_ID?: string
	APPLE_CLIENT_SECRET?: string
	APPLE_TEAM_ID?: string
	APPLE_KEY_ID?: string
	APPLE_PRIVATE_KEY?: string
}

/**
 * Whether Apple sign-in can be offered: a client id plus either a pre-generated client secret or the
 * team/key/private-key trio used to sign one.
 */
export function isAppleConfigured(values: AppleConfigEnv): boolean {
	return Boolean(
		values.APPLE_CLIENT_ID &&
			(values.APPLE_CLIENT_SECRET ||
				(values.APPLE_TEAM_ID && values.APPLE_KEY_ID && values.APPLE_PRIVATE_KEY)),
	)
}
