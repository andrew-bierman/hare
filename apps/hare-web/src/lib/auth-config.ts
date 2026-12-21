// Browser-safe Eden API call for non-secret sign-in configuration.
import { apiClient, unwrap } from './api-client'

export type { SignInConfig } from '@hare/core/schemas'

export async function getSignInConfig() {
	return unwrap(await (await apiClient()).v1['sign-in-config'].get())
}
