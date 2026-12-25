// Browser-safe TanStack Query options and Eden API calls for org BYOK provider keys.
// Keys are write-only: responses carry masked metadata (last4 + status) only, never plaintext.
import { byokProviderOf, isModelId } from '@hare/definition'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

/** Returns `input` trimmed if it is a valid custom model ID not already in `models`. */
export function customModelCandidate(
	input: string,
	models: ReadonlyArray<{ id: string }>,
): string | null {
	const trimmed = input.trim()
	if (!trimmed || !isModelId(trimmed)) return null
	return models.some((m) => m.id === trimmed) ? null : trimmed
}

/** Whether `modelId` is a valid model ID backed by one of `activeProviders`. */
export function isByokCustomModel(modelId: string, activeProviders?: ReadonlySet<string>): boolean {
	if (!isModelId(modelId)) return false
	const provider = byokProviderOf(modelId)
	return provider !== null && Boolean(activeProviders?.has(provider))
}

export type OrgProviderKeyMetadata = {
	id: string
	organizationId: string
	provider: string
	last4: string
	gatewayId: string | null
	baseUrl: string | null
	status: 'active' | 'revoked'
	verifiedAt: string | null
	rotatedAt: string | null
	createdBy: string | null
	createdAt: string
	updatedAt: string
}

export type ByokKeyTestResult = {
	ok: boolean
	reason?: 'missing' | 'revoked' | 'invalid' | 'decrypt_failed' | 'unreachable'
	/** Why the provider refused the key or could not be asked; never the key itself. */
	detail?: string
}

export const orgProviderKeysQueryKey = (orgId: string) => ['org-provider-keys', orgId] as const

export const orgProviderKeysQuery = (orgId: string) =>
	queryOptions({
		queryKey: orgProviderKeysQueryKey(orgId),
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId })['provider-keys'].get()),
		enabled: Boolean(orgId),
	})

async function providerKeyTarget(orgId: string, provider: string) {
	const { v1 } = await apiClient()
	return v1.orgs({ orgId })['provider-keys']({ provider })
}

export type ByokKeyOptions = {
	gatewayId?: string | null
	baseUrl?: string | null
}

export async function addOrgProviderKey(
	orgId: string,
	provider: string,
	apiKey: string,
	options?: ByokKeyOptions,
): Promise<OrgProviderKeyMetadata> {
	const target = await providerKeyTarget(orgId, provider)
	return unwrap(
		await target.put({
			apiKey,
			...(options?.gatewayId !== undefined && { gatewayId: options.gatewayId }),
			...(options?.baseUrl !== undefined && { baseUrl: options.baseUrl }),
		}),
	)
}

export async function rotateOrgProviderKey(
	orgId: string,
	provider: string,
	apiKey: string,
	options?: ByokKeyOptions,
): Promise<OrgProviderKeyMetadata> {
	const target = await providerKeyTarget(orgId, provider)
	return unwrap(
		await target.rotate.post({
			apiKey,
			...(options?.gatewayId !== undefined && { gatewayId: options.gatewayId }),
			...(options?.baseUrl !== undefined && { baseUrl: options.baseUrl }),
		}),
	)
}

export async function testOrgProviderKey(
	orgId: string,
	provider: string,
): Promise<ByokKeyTestResult> {
	const target = await providerKeyTarget(orgId, provider)
	return unwrap(await target.test.post())
}

export async function deleteOrgProviderKey(
	orgId: string,
	provider: string,
): Promise<{ provider: string; deleted: boolean }> {
	const target = await providerKeyTarget(orgId, provider)
	return unwrap(await target.delete())
}
