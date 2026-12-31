// Core operations for per-org BYOK provider keys (plan §6a). Keys are envelope-encrypted at
// rest under BYOK_KEK (falling back to WEBHOOK_KEK); plaintext is accepted only in a request
// body, is never stored, and is never returned — every output is masked metadata (last4 + status).
import {
	addOrgProviderKey,
	deleteOrgProviderKey,
	getOrgProviderKey,
	getOrgProviderKeyForRequest,
	type OrgProviderKeyMetadata,
	rotateOrgProviderKey,
	testOrgProviderKey,
	listOrgProviderKeys,
} from '@hare/data'
import { byokProviderNameProblem, isByokVendor, parseCloudflareGatewayUrl } from '@hare/definition'
import * as z from 'zod'
import { listProviderModels } from './byok-model-list'
import { chatModelsOf } from './live-byok-models'
import { probeProviderKey } from './byok-probe'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES } from './schemas'

export const OrgProviderKeyMetadataOutput = z.object({
	id: z.string(),
	organizationId: z.string(),
	provider: z.string(),
	last4: z.string(),
	gatewayId: z.string().nullable(),
	baseUrl: z.string().nullable(),
	status: z.enum(['active', 'revoked']),
	verifiedAt: z.string().nullable(),
	rotatedAt: z.string().nullable(),
	createdBy: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
})
export type OrgProviderKeyMetadataOutput = z.infer<typeof OrgProviderKeyMetadataOutput>

export const OrgProviderKeyTargetInput = z.object({
	orgId: z.string().min(1).describe('Organization ID'),
	provider: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.describe(
			'Provider or gateway name: a vendor (anthropic, openai, google, minimax), a Cloudflare AI Gateway (cfgateway, cfgateway-2), or any custom name with a baseUrl.',
		),
})
export type OrgProviderKeyTargetInput = z.infer<typeof OrgProviderKeyTargetInput>

const secret = (name: string) =>
	z
		.string()
		.trim()
		.min(1)
		.refine((value) => !/[\r\n]/.test(value), `${name} must be a single line.`)

export const AddOrgProviderKeyBody = z.object({
	/**
	 * Plaintext provider key; encrypted before storage and never returned. Optional only with a `gatewayToken`,
	 * for a gateway that stores the provider keys or bills for them itself.
	 */
	apiKey: secret('Provider key')
		.nullish()
		.describe('Plaintext provider or gateway API key; encrypted at rest and never returned.'),
	/**
	 * Token for the customer's own Cloudflare AI Gateway, sent as `cf-aig-authorization`. Encrypted and never
	 * returned. Needs a `baseUrl` on gateway.ai.cloudflare.com.
	 */
	gatewayToken: secret('Gateway token')
		.nullish()
		.describe(
			'Optional token for a Cloudflare AI Gateway (sent as cf-aig-authorization); encrypted at rest and never returned. Requires a gateway.ai.cloudflare.com baseUrl.',
		),
	/**
	 * Optional id of a Cloudflare AI Gateway on the deployment's own account to route this provider
	 * through, in place of the deployment default. Ignored when `baseUrl` is set.
	 */
	gatewayId: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.nullish()
		.describe(
			'Optional Cloudflare AI Gateway ID on the deployment account to route this provider through. Ignored when baseUrl is set.',
		),
	/**
	 * Optional base URL requests are sent straight to with this key: a vendor API
	 * ("https://api.minimax.io/v1") or the customer's own gateway (an OpenRouter, LiteLLM or
	 * "https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat" endpoint).
	 */
	baseUrl: z
		.string()
		.trim()
		.url()
		.max(512)
		.nullish()
		.describe(
			'Optional base URL for a vendor API or custom gateway (e.g. OpenRouter, LiteLLM, or Cloudflare AI Gateway URL).',
		),
})
export type AddOrgProviderKeyBody = z.infer<typeof AddOrgProviderKeyBody>

export const AddOrgProviderKeyInput = OrgProviderKeyTargetInput.extend(AddOrgProviderKeyBody.shape)
export type AddOrgProviderKeyInput = z.infer<typeof AddOrgProviderKeyInput>

export const RotateOrgProviderKeyInput = AddOrgProviderKeyInput
export type RotateOrgProviderKeyInput = z.infer<typeof RotateOrgProviderKeyInput>

/** Why a provider's secrets cannot be used as given, or null: one is needed, and a gateway token needs its gateway. */
function credentialProblem(input: AddOrgProviderKeyBody): string | null {
	if (!input.apiKey && !input.gatewayToken) return 'Enter a provider key or a gateway token.'
	if (input.gatewayToken && !parseCloudflareGatewayUrl(input.baseUrl)) {
		return 'A gateway token needs the base URL of a Cloudflare AI Gateway.'
	}
	return null
}

/**
 * Why a new key cannot be saved, or null. An org saves as many providers and gateways as it likes, one
 * key per name: a vendor, or any name of its own with the base URL of its gateway. The name must be one
 * a model id can start with, and a provider of the org's own must say where its requests go.
 */
export function newProviderKeyProblem(input: AddOrgProviderKeyInput): string | null {
	const problem = byokProviderNameProblem(input.provider) ?? credentialProblem(input)
	return problem ?? endpointProblem(input)
}

/** Why a provider has nowhere to send its requests, or null: only a vendor has an endpoint of its own. */
function endpointProblem(input: {
	provider: string
	baseUrl?: string | null
	gatewayId?: string | null
}): string | null {
	if (isByokVendor(input.provider) || input.baseUrl || input.gatewayId) return null
	return 'A provider of your own needs a base URL: the endpoint of your gateway.'
}

export const ListOrgProviderKeysOutput = z.array(OrgProviderKeyMetadataOutput)
export type ListOrgProviderKeysOutput = z.infer<typeof ListOrgProviderKeysOutput>

export const TestOrgProviderKeyOutput = z.object({
	ok: z.boolean(),
	reason: z.enum(['missing', 'revoked', 'invalid', 'decrypt_failed', 'unreachable']).optional(),
	/** Why the provider refused the key or could not be asked. Never holds the key. */
	detail: z.string().optional(),
})
export type TestOrgProviderKeyOutput = z.infer<typeof TestOrgProviderKeyOutput>

export const ListOrgProviderModelsOutput = z.object({
	/** `id` is what an agent selects: `<provider>/<model>`. */
	models: z.array(z.object({ id: z.string(), label: z.string() })),
	/** Why the list is empty, or null. Any model id can be used whether it is listed or not. */
	detail: z.string().nullable(),
})
export type ListOrgProviderModelsOutput = z.infer<typeof ListOrgProviderModelsOutput>

export const DeleteOrgProviderKeyOutput = z.object({
	provider: z.string(),
	deleted: z.boolean(),
})
export type DeleteOrgProviderKeyOutput = z.infer<typeof DeleteOrgProviderKeyOutput>

function toOutput(meta: OrgProviderKeyMetadata): OrgProviderKeyMetadataOutput {
	return {
		id: meta.id,
		organizationId: meta.organizationId,
		provider: meta.provider,
		last4: meta.last4,
		gatewayId: meta.gatewayId,
		baseUrl: meta.baseUrl,
		status: meta.status,
		verifiedAt: meta.verifiedAt ? meta.verifiedAt.toISOString() : null,
		rotatedAt: meta.rotatedAt ? meta.rotatedAt.toISOString() : null,
		createdBy: meta.createdBy,
		createdAt: meta.createdAt.toISOString(),
		updatedAt: meta.updatedAt.toISOString(),
	}
}

/** The key that decrypts BYOK provider keys: `BYOK_KEK`, or `WEBHOOK_KEK` where only that is set. */
export function requireKek(ctx: { byokKek?: string; webhookKek?: string }): string {
	const kek = ctx.byokKek?.trim() || ctx.webhookKek?.trim()
	if (!kek)
		throw new OperationError(
			'BAD_REQUEST',
			'BYOK keys are not configured on this deployment (missing BYOK_KEK).',
		)
	return kek
}

function requireOrg(ctx: { org?: { id: string } }): string {
	const orgId = ctx.org?.id
	if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
	return orgId
}

export const listOrgProviderKeysOp = defineOperation({
	name: 'listOrgProviderKeys',
	summary: 'List an org’s BYOK provider keys (masked metadata only, never plaintext)',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/provider-keys' },
	input: z.object({ orgId: z.string().min(1) }),
	output: ListOrgProviderKeysOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		return (await listOrgProviderKeys(ctx.db, { organizationId: orgId })).map(toOutput)
	},
})

export const addOrgProviderKeyOp = defineOperation({
	name: 'addOrgProviderKey',
	summary:
		'Add (or replace) an org’s BYOK key for a vendor or a provider/gateway of its own; any number of providers, one key per name; plaintext is never returned',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'PUT', path: '/orgs/:orgId/provider-keys/:provider' },
	input: AddOrgProviderKeyInput,
	output: OrgProviderKeyMetadataOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		const problem = newProviderKeyProblem(input)
		if (problem) throw new OperationError('BAD_REQUEST', problem)
		return toOutput(
			await addOrgProviderKey(ctx.db, {
				organizationId: orgId,
				provider: input.provider,
				plaintext: input.apiKey ?? null,
				gatewayToken: input.gatewayToken ?? null,
				kek: requireKek(ctx),
				gatewayId: input.gatewayId ?? null,
				baseUrl: input.baseUrl ?? null,
				createdBy: ctx.principal.user.id,
			}),
		)
	},
})

export const rotateOrgProviderKeyOp = defineOperation({
	name: 'rotateOrgProviderKey',
	summary:
		'Replace an org’s BYOK key (and gateway token) for a provider with new ones; plaintext is never returned',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/provider-keys/:provider/rotate' },
	input: RotateOrgProviderKeyInput,
	output: OrgProviderKeyMetadataOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		// A rotation that leaves `baseUrl` or `gatewayId` out keeps the saved one, so the key is judged against those.
		// When the request is already self-validating (no missing baseUrl/gatewayId needed), skip the pre-read and
		// let `rotateOrgProviderKey` check existence atomically in one D1 round trip.
		const needsSavedBaseUrl = Boolean(input.gatewayToken) && input.baseUrl === undefined
		const needsSavedEndpoint =
			!isByokVendor(input.provider) &&
			!input.baseUrl &&
			!input.gatewayId &&
			(input.baseUrl === undefined || input.gatewayId === undefined)
		const directProblem =
			needsSavedBaseUrl || needsSavedEndpoint
				? null
				: (credentialProblem(input) ?? endpointProblem(input))
		if (needsSavedBaseUrl || needsSavedEndpoint || directProblem !== null) {
			const saved = await getOrgProviderKey(ctx.db, {
				organizationId: orgId,
				provider: input.provider,
			})
			if (!saved)
				throw new OperationError('NOT_FOUND', `No BYOK key for ${input.provider} to rotate`)
			const next = {
				...input,
				baseUrl: input.baseUrl === undefined ? saved.baseUrl : input.baseUrl,
				gatewayId: input.gatewayId === undefined ? saved.gatewayId : input.gatewayId,
			}
			const problem = credentialProblem(next) ?? endpointProblem(next)
			if (problem) throw new OperationError('BAD_REQUEST', problem)
		}
		try {
			return toOutput(
				await rotateOrgProviderKey(ctx.db, {
					organizationId: orgId,
					provider: input.provider,
					plaintext: input.apiKey ?? null,
					gatewayToken: input.gatewayToken ?? null,
					kek: requireKek(ctx),
					...(input.gatewayId !== undefined && { gatewayId: input.gatewayId }),
					...(input.baseUrl !== undefined && { baseUrl: input.baseUrl }),
				}),
			)
		} catch (error) {
			if (error instanceof Error && /No BYOK key/.test(error.message))
				throw new OperationError('NOT_FOUND', error.message)
			throw error
		}
	},
})

export const testOrgProviderKeyOp = defineOperation({
	name: 'testOrgProviderKey',
	summary:
		'Check an org’s stored BYOK key against its provider or gateway (decrypts in memory, never returns plaintext)',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/provider-keys/:provider/test' },
	input: OrgProviderKeyTargetInput,
	output: TestOrgProviderKeyOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		const result = await testOrgProviderKey(ctx.db, {
			organizationId: orgId,
			provider: input.provider,
			kek: requireKek(ctx),
			validate: ({ apiKey, gatewayToken, baseUrl }) =>
				probeProviderKey({
					provider: input.provider,
					apiKey,
					gatewayToken,
					baseUrl,
					hareHosts: ctx.hareHosts,
					fetch: ctx.fetch,
				}),
		})
		return result
	},
})

export const checkProviderConnectionOp = defineOperation({
	name: 'checkProviderConnection',
	summary: 'Check a provider key or gateway before saving it; nothing is stored or returned',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: false,
	http: { method: 'POST', path: '/orgs/:orgId/provider-keys/:provider/check' },
	input: AddOrgProviderKeyInput,
	output: TestOrgProviderKeyOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		const problem = newProviderKeyProblem(input)
		if (problem) throw new OperationError('BAD_REQUEST', problem)
		const verdict = await probeProviderKey({
			provider: input.provider,
			apiKey: input.apiKey ?? null,
			gatewayToken: input.gatewayToken ?? null,
			baseUrl: input.baseUrl ?? null,
			hareHosts: ctx.hareHosts,
			fetch: ctx.fetch,
		})
		if (verdict.status === 'valid') return { ok: true }
		return { ok: false, reason: verdict.status, detail: verdict.detail }
	},
})

export const listOrgProviderModelsOp = defineOperation({
	name: 'listOrgProviderModels',
	summary:
		'List the chat models a provider or gateway offers on the org’s stored key, asked live, newest first',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/provider-keys/:provider/models' },
	input: OrgProviderKeyTargetInput,
	output: ListOrgProviderModelsOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		const key = await getOrgProviderKeyForRequest(ctx.db, {
			organizationId: orgId,
			provider: input.provider,
			kek: requireKek(ctx),
		})
		if (key.status !== 'ok') {
			return { models: [], detail: `The ${input.provider} key is ${key.status}.` }
		}
		const list = await listProviderModels({
			provider: input.provider,
			apiKey: key.apiKey,
			gatewayToken: key.gatewayToken,
			baseUrl: key.baseUrl,
			hareHosts: ctx.hareHosts,
			fetch: ctx.fetch,
		})
		const models = await chatModelsOf({ ctx, provider: input.provider, models: list.models })
		return { models: models.map(({ id, label }) => ({ id, label })), detail: list.detail }
	},
})

export const deleteOrgProviderKeyOp = defineOperation({
	name: 'deleteOrgProviderKey',
	summary: 'Delete an org’s BYOK key for a provider',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/provider-keys/:provider' },
	input: OrgProviderKeyTargetInput,
	output: DeleteOrgProviderKeyOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		const deleted = await deleteOrgProviderKey(ctx.db, {
			organizationId: orgId,
			provider: input.provider,
		})
		return { provider: input.provider, deleted }
	},
})
