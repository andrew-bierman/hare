// Browser-safe Eden API call for non-secret sign-in configuration.
import type { SignInConfig } from '@hare/core'
import { apiClient, unwrap } from './api-client'

export type { SignInConfig }

export async function getSignInConfig(): Promise<SignInConfig> {
	return unwrap(await (await apiClient()).v1['sign-in-config'].get())
}
