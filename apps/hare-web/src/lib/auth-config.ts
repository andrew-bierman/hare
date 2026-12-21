// Server function exposing non-secret sign-in configuration to /sign-in without pulling cloudflare:workers into the client.
import { env } from 'cloudflare:workers'
import { isSelfHosted, parseHareMode } from '@hare/kit/browser'
import { createIsomorphicFn, createServerFn } from '@tanstack/react-start'

export interface SignInConfig {
	mode: 'hosted' | 'self'
	githubConfigured: boolean
	emailPasswordEnabled: boolean
}

function readSignInConfig(): SignInConfig {
	return {
		mode: parseHareMode(env.HARE_MODE),
		githubConfigured: Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()),
		emailPasswordEnabled: isSelfHosted(env.HARE_MODE),
	}
}

export const getSignInConfigServerFn = createServerFn({ method: 'GET' }).handler(() =>
	readSignInConfig(),
)

export const getSignInConfig = createIsomorphicFn()
	.server(() => readSignInConfig())
	.client(() => getSignInConfigServerFn())
