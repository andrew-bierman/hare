import { authClient } from '@/lib/auth-client'

export type SocialSignInProvider = 'github' | 'apple'

export function socialSignInOptions(provider: SocialSignInProvider) {
	return {
		provider,
		callbackURL: '/',
		errorCallbackURL: '/sign-in',
	}
}

export async function signInWithSocial(
	provider: SocialSignInProvider,
	client: Pick<typeof authClient, 'signIn'> = authClient,
) {
	return client.signIn.social(socialSignInOptions(provider))
}
