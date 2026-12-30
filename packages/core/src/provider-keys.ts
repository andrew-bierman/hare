// Org provider keys (BYOK): list, set, revoke. Plaintext is accepted once on
// write, encrypted under BYOK_KEK with AAD `{organizationId}:{provider}`, and
// never returned again — only `last4` leaves the server.
import { encryptProviderKey, maskProviderKey, providerKeyAad, validateProviderKey } from '@hare/kit'
import { listProviderKeys, revokeProviderKey, upsertProviderKey } from '@hare/data'
import { z } from 'zod'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES } from './schemas'

const ProviderKeyView = z.object({
	id: z.string(),
	organizationId: z.string(),
	provider: z.string(),
	last4: z.string(),
	status: z.string(),
	createdAt: z.number(),
	updatedAt: z.number(),
})

export const ListProviderKeysOutput = z.object({
	keys: z.array(ProviderKeyView),
})

export const SetProviderKeyBody = z.object({
	provider: z.enum(['anthropic', 'openai', 'google']),
	apiKey: z.string().min(1),
})
export type SetProviderKeyBody = z.infer<typeof SetProviderKeyBody>

export const SetProviderKeyInput = SetProviderKeyBody.extend({
	orgId: z.string().min(1),
})
export type SetProviderKeyInput = z.infer<typeof SetProviderKeyInput>

export const SetProviderKeyOutput = ProviderKeyView

export const RevokeProviderKeyInput = z.object({
	orgId: z.string().min(1),
	provider: z.enum(['anthropic', 'openai', 'google']),
})

export const RevokeProviderKeyOutput = z.object({
	revoked: z.boolean(),
})

export const listProviderKeysOp = defineOperation({
	name: 'listProviderKeys',
	summary: 'List the org’s BYOK provider keys (masked)',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/provider-keys' },
	input: z.object({ orgId: z.string().min(1) }),
	output: ListProviderKeysOutput,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const keys = await listProviderKeys(ctx.db, org.id)
		return {
			keys: keys.map((k) => ({
				...k,
				createdAt: k.createdAt.getTime(),
				updatedAt: k.updatedAt.getTime(),
			})),
		}
	},
})

export const setProviderKeyOp = defineOperation({
	name: 'setProviderKey',
	summary: 'Set (or rotate) an org’s BYOK key for one provider',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/provider-keys' },
	input: SetProviderKeyInput,
	output: SetProviderKeyOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const kek = ctx.byokKek?.trim()
		if (!kek)
			throw new OperationError(
				'NOT_FOUND',
				'Provider keys are not configured on this deployment (missing BYOK_KEK).',
			)
		const plaintext = validateProviderKey(input.apiKey)
		const { ciphertext, iv } = await encryptProviderKey({
			kek,
			plaintext,
			aad: providerKeyAad({ organizationId: org.id, provider: input.provider }),
		})
		const row = await upsertProviderKey(ctx.db, {
			id: crypto.randomUUID(),
			organizationId: org.id,
			provider: input.provider,
			ciphertext,
			iv,
			last4: maskProviderKey(plaintext),
		})
		return {
			...row,
			createdAt: row.createdAt.getTime(),
			updatedAt: row.updatedAt.getTime(),
		}
	},
})

export const revokeProviderKeyOp = defineOperation({
	name: 'revokeProviderKey',
	summary: 'Revoke an org’s BYOK key for one provider',
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/provider-keys/:provider' },
	input: RevokeProviderKeyInput,
	output: RevokeProviderKeyOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const revoked = await revokeProviderKey(ctx.db, {
			organizationId: org.id,
			provider: input.provider,
		})
		return { revoked }
	},
})
