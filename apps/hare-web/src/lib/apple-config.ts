/** Server-side Apple sign-in env used to compute `appleConfigured`. */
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
	const has = (value: string | undefined) => Boolean(value?.trim())
	const hasClientId = has(values.APPLE_CLIENT_ID)
	const hasStaticSecret = has(values.APPLE_CLIENT_SECRET)
	const hasKeySecret =
		has(values.APPLE_TEAM_ID) && has(values.APPLE_KEY_ID) && has(values.APPLE_PRIVATE_KEY)
	return hasClientId && (hasStaticSecret || hasKeySecret)
}
