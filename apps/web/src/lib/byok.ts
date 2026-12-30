// Browser-safe TanStack Query options and Eden API calls for org BYOK provider keys.
// Keys are write-only: responses carry masked metadata (last4 + status) only, never plaintext.
import { byokProviderOf, type ByokProviders, byokProvidersOf, isModelId } from '@hare/definition'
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

const EMPTY_PROVIDER_KEYS: readonly OrgProviderKeyMetadata[] = []

/**
 * What a typed model would be called on each of the organization's Cloudflare AI Gateways, when it names a
 * provider the organization has no key for: `anthropic/<model>` becomes `cfgateway/anthropic/<model>`.
 */
export function gatewayModelCandidates(
	input: string,
	options: ByokProviders & { models: ReadonlyArray<{ id: string }> },
): string[] {
	if (options.unifiedGateways.size === 0) return []
	const typed = input.trim()
	if (!isModelId(typed)) return []
	const provider = byokProviderOf(typed)
	if (provider && options.activeProviders.has(provider)) return []
	const upstream = provider ? typed : `workers-ai/${typed}`
	const existingIds = new Set<string>()
	for (const model of options.models) existingIds.add(model.id)
	const candidates: string[] = []
	for (const gateway of options.unifiedGateways) {
		const id = `${gateway}/${upstream}`
		if (isModelId(id) && !existingIds.has(id)) candidates.push(id)
	}
	return candidates
}

/** The organization's own keys, as a model picker needs them. */
export interface OrgByok extends ByokProviders {
	orgId: string
}

export const orgByok = (
	orgId: string,
	keys: readonly OrgProviderKeyMetadata[] | undefined,
): OrgByok => ({ orgId, ...byokProvidersOf(keys ?? EMPTY_PROVIDER_KEYS) })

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

/** Wrapped in an object: awaiting a treaty proxy itself would call its `.then` as a route and never settle. */
async function providerKeyTarget(orgId: string, provider: string) {
	const { v1 } = await apiClient()
	return { target: v1.orgs({ orgId })['provider-keys']({ provider }) }
}

/** The model list is live but slow to change; a provider that has none is not asked again and again. */
const PROVIDER_MODELS_STALE_MS = 10 * 60_000

/** The models a saved provider or gateway lists, asked on the organization's stored key. */
export const orgProviderModelsQuery = (orgId: string, provider: string) =>
	queryOptions({
		queryKey: [...orgProviderKeysQueryKey(orgId), provider, 'models'] as const,
		queryFn: async () => {
			const { target } = await providerKeyTarget(orgId, provider)
			return unwrap(await target.models.get())
		},
		staleTime: PROVIDER_MODELS_STALE_MS,
		retry: false,
	})

export interface ByokKeyRequest {
	provider: string
	/** Null when a Cloudflare AI Gateway holds the provider keys and `gatewayToken` is enough. */
	apiKey: string | null
	gatewayToken: string | null
	gatewayId: string | null
	baseUrl: string | null
}

export async function addOrgProviderKey(
	orgId: string,
	{ provider, ...body }: ByokKeyRequest,
): Promise<OrgProviderKeyMetadata> {
	const { target } = await providerKeyTarget(orgId, provider)
	return unwrap(await target.put(body))
}

export async function rotateOrgProviderKey(
	orgId: string,
	{ provider, ...body }: ByokKeyRequest,
): Promise<OrgProviderKeyMetadata> {
	const { target } = await providerKeyTarget(orgId, provider)
	return unwrap(await target.rotate.post(body))
}

/** Tests a key that is not saved yet. Nothing is stored. */
export async function checkProviderConnection(
	orgId: string,
	{ provider, ...body }: ByokKeyRequest,
): Promise<ByokKeyTestResult> {
	const { target } = await providerKeyTarget(orgId, provider)
	return unwrap(await target.check.post(body))
}

export async function testOrgProviderKey(
	orgId: string,
	provider: string,
): Promise<ByokKeyTestResult> {
	const { target } = await providerKeyTarget(orgId, provider)
	return unwrap(await target.test.post())
}

export async function deleteOrgProviderKey(
	orgId: string,
	provider: string,
): Promise<{ provider: string; deleted: boolean }> {
	const { target } = await providerKeyTarget(orgId, provider)
	return unwrap(await target.delete())
}
