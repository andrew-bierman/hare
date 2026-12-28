// Pure form-state, validation, and request-building helpers for BYOK provider keys.
import {
	byokProviderNameProblem,
	CLOUDFLARE_DEFAULT_GATEWAY_ID,
	CLOUDFLARE_GATEWAY_PROVIDER,
	cloudflareAccountIdProblem,
	cloudflareGatewayBaseUrl,
	cloudflareGatewayIdProblem,
	isByokVendor,
	parseCloudflareGatewayUrl,
} from '@hare/definition'
import type { ByokKeyRequest, OrgProviderKeyMetadata } from '@/lib/byok'

export const BYOK_PROVIDERS = ['google', 'minimax', 'anthropic', 'openai'] as const

/**
 * Other gateways the customer runs or pays for themselves: a provider name of their choosing plus the base
 * URL requests go to. `<…>` parts are placeholders the form refuses until they are filled in.
 */
export const BYOK_GATEWAY_PRESETS = [
	{ label: 'OpenRouter', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
	{ label: 'LiteLLM', provider: 'litellm', baseUrl: 'https://<your-litellm-host>/v1' },
] as const

/**
 * `base`, or `base-2`, `base-3`… when that name is taken: each saved provider has its own name, so a
 * second gateway of the same kind is added beside the first instead of replacing its key.
 */
export function freeProviderName(base: string, existing: readonly string[]): string {
	const taken = new Set(existing)
	if (!taken.has(base)) return base
	for (let n = 2; ; n++) {
		const name = `${base}-${n}`
		if (!taken.has(name)) return name
	}
}

export type ByokKeyKind = 'cloudflare' | 'provider'

export interface ByokKeyFormState {
	kind: ByokKeyKind
	provider: string
	apiKey: string
	/** `cloudflare` only. */
	accountId: string
	cloudflareGatewayId: string
	gatewayToken: string
	/** `provider` only: a gateway on the deployment's account, and the endpoint requests go to. */
	gatewayId: string
	baseUrl: string
}

export type ByokKeyProblems = Record<Exclude<keyof ByokKeyFormState, 'kind'>, string | null>

export const NO_BYOK_KEY_PROBLEMS: ByokKeyProblems = {
	provider: null,
	apiKey: null,
	accountId: null,
	cloudflareGatewayId: null,
	gatewayToken: null,
	gatewayId: null,
	baseUrl: null,
}

export function initialByokKeyForm(kind: ByokKeyKind = 'provider'): ByokKeyFormState {
	return {
		kind,
		provider: '',
		apiKey: '',
		accountId: '',
		cloudflareGatewayId: '',
		gatewayToken: '',
		gatewayId: '',
		baseUrl: '',
	}
}

/** An empty form for a new Cloudflare AI Gateway, under a name that is still free. */
export function cloudflareKeyForm(existingProviders: readonly string[]): ByokKeyFormState {
	return {
		...initialByokKeyForm('cloudflare'),
		provider: freeProviderName(CLOUDFLARE_GATEWAY_PROVIDER, existingProviders),
		cloudflareGatewayId: CLOUDFLARE_DEFAULT_GATEWAY_ID,
	}
}

/**
 * The form that rotates a saved key. A gateway saved with one provider's own path (such as `/openai`) keeps
 * its base URL as it is, so the agents that use it keep working.
 */
export function rotateKeyForm(key: OrgProviderKeyMetadata): ByokKeyFormState {
	const gateway = parseCloudflareGatewayUrl(key.baseUrl)
	return gateway?.unified
		? {
				...initialByokKeyForm('cloudflare'),
				provider: key.provider,
				accountId: gateway.accountId,
				cloudflareGatewayId: gateway.gatewayId,
			}
		: {
				...initialByokKeyForm(),
				provider: key.provider,
				gatewayId: key.gatewayId ?? '',
				baseUrl: key.baseUrl ?? '',
			}
}

function isValidHttpUrl(value: string): boolean {
	try {
		const url = new URL(value)
		return url.protocol === 'http:' || url.protocol === 'https:'
	} catch {
		return false
	}
}

const lineProblem = (value: string, name: string) =>
	/[\r\n]/.test(value.trim()) ? `The ${name} must be a single line.` : null

function endpointProblem(form: ByokKeyFormState): string | null {
	const provider = form.provider.trim()
	const baseUrl = form.baseUrl.trim()
	if (!baseUrl) {
		// Only a known vendor has an API of its own to fall back to.
		return !byokProviderNameProblem(provider) && !isByokVendor(provider) && !form.gatewayId.trim()
			? 'A provider of your own needs a base URL: the endpoint of your gateway.'
			: null
	}
	if (/[<>]/.test(baseUrl)) return 'Replace the <placeholders> in the URL with your own values.'
	return isValidHttpUrl(baseUrl) ? null : 'Enter a valid URL (e.g. https://api.minimax.io/v1).'
}

export function byokKeyProblems(
	form: ByokKeyFormState,
	/** Names already saved, when adding: a new key under one of them would replace it. */
	existingProviders: readonly string[] = [],
): ByokKeyProblems {
	const provider = form.provider.trim()
	const shared = {
		...NO_BYOK_KEY_PROBLEMS,
		provider:
			byokProviderNameProblem(provider) ??
			(existingProviders.includes(provider)
				? `A key named ${provider} is already saved. Rotate it, or use another name (e.g. ${freeProviderName(provider, existingProviders)}) to add another.`
				: null),
		apiKey: lineProblem(form.apiKey, 'key'),
	}
	if (form.kind === 'cloudflare') {
		return {
			...shared,
			accountId: cloudflareAccountIdProblem(form.accountId.trim()),
			cloudflareGatewayId: cloudflareGatewayIdProblem(form.cloudflareGatewayId.trim()),
			gatewayToken:
				!form.gatewayToken.trim() && !form.apiKey.trim()
					? 'Enter a gateway token, a provider key, or both.'
					: lineProblem(form.gatewayToken, 'token'),
		}
	}
	return {
		...shared,
		apiKey: form.apiKey.trim() ? shared.apiKey : 'Enter the provider key.',
		gatewayId:
			form.gatewayId.trim().length > 64 ? 'Gateway ID must be 64 characters or fewer.' : null,
		baseUrl: endpointProblem(form),
	}
}

/** What a filled-in form saves or tests. */
export function byokKeyRequest(form: ByokKeyFormState): ByokKeyRequest {
	const provider = form.provider.trim()
	const apiKey = form.apiKey.trim() || null
	if (form.kind === 'cloudflare') {
		return {
			provider,
			apiKey,
			gatewayToken: form.gatewayToken.trim() || null,
			gatewayId: null,
			baseUrl: cloudflareGatewayBaseUrl({
				accountId: form.accountId.trim(),
				gatewayId: form.cloudflareGatewayId.trim(),
			}),
		}
	}
	return {
		provider,
		apiKey,
		gatewayToken: null,
		gatewayId: form.gatewayId.trim() || null,
		baseUrl: form.baseUrl.trim() || null,
	}
}
