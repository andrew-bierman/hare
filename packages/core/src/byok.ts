// Core operations for per-org BYOK provider keys (plan §6a). Keys are envelope-encrypted at
// rest under BYOK_KEK (falling back to WEBHOOK_KEK); plaintext is accepted only in a request
// body, is never stored, and is never returned — every output is masked metadata (last4 + status).
import {
	addOrgProviderKey,
	deleteOrgProviderKey,
	type OrgProviderKeyMetadata,
	rotateOrgProviderKey,
	testOrgProviderKey,
	listOrgProviderKeys,
} from '@hare/data'
import { byokProviderNameProblem, isByokVendor } from '@hare/definition'
import * as z from 'zod'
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

export const AddOrgProviderKeyBody = z.object({
	/** Plaintext provider key; encrypted before storage and never returned. */
	apiKey: z
		.string()
		.trim()
		.min(1)
		.refine((value) => !/[\r\n]/.test(value), 'Provider key must be a single line.')
		.describe('Plaintext provider or gateway API key; encrypted at rest and never returned.'),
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
	 * "https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/<provider>" endpoint).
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

/**
 * Why a new key cannot be saved, or null. An org saves as many providers and gateways as it likes, one
 * key per name: a vendor, or any name of its own with the base URL of its gateway. The name must be one
 * a model id can start with, and a provider of the org's own must say where its requests go.
 */
export function newProviderKeyProblem(input: {
	provider: string
	gatewayId?: string | null
	baseUrl?: string | null
}): string | null {
	const problem = byokProviderNameProblem(input.provider)
	if (problem) return problem
	if (!isByokVendor(input.provider) && !input.baseUrl && !input.gatewayId) {
		return 'A provider of your own needs a base URL: the endpoint of your gateway.'
	}
	return null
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

function requireKek(ctx: { byokKek?: string; webhookKek?: string }): string {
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
				plaintext: input.apiKey,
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
	summary: 'Replace an org’s BYOK key for a provider with a new key; plaintext is never returned',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/provider-keys/:provider/rotate' },
	input: RotateOrgProviderKeyInput,
	output: OrgProviderKeyMetadataOutput,
	run: async (ctx, input) => {
		const orgId = requireOrg(ctx)
		if (input.orgId !== orgId) throw new OperationError('FORBIDDEN', 'Organization mismatch.')
		try {
			return toOutput(
				await rotateOrgProviderKey(ctx.db, {
					organizationId: orgId,
					provider: input.provider,
					plaintext: input.apiKey,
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
			validate: ({ apiKey, baseUrl }) =>
				probeProviderKey({
					provider: input.provider,
					apiKey,
					baseUrl,
					hareHosts: ctx.hareHosts,
					fetch: ctx.fetch,
				}),
		})
		return result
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
