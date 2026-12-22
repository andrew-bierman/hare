import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const connectedAppsQuery = () =>
	queryOptions({
		queryKey: ['connected-apps'] as const,
		queryFn: async () => unwrap(await (await apiClient()).v1.me['connected-apps'].get()),
	})

export async function revokeConnectedAppRequest(consentId: string) {
	return unwrap(await (await apiClient()).v1.me['connected-apps']({ consentId }).delete())
}
