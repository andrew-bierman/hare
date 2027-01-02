import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { CONNECT_AUDIENCE } from '@hare/data/connect'
import { REFUSALS } from '@hare/data/refusals'
import { agents, agentVersions, orgBilling, orgProviderKeys } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import { issueConnectToken } from '../src/lib/connect-token'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

/** A signed-up owner with an agent in their personal org and some credit. */
async function ownerWithAgent(email: string, balanceMicroUsd = 1_000_000) {
	const owner = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: owner.headers })
	const agentId = `agent-${crypto.randomUUID()}`
	await db
		.insert(agents)
		.values({ id: agentId, organizationId, name: 'Helper', templateId: 'assistant' })
	await db
		.update(orgBilling)
		.set({ balanceMicroUsd })
		.where(eq(orgBilling.organizationId, organizationId))
	return { ...owner, organizationId, agentId }
}

const issue = (headers: Headers, agentId: string) =>
	issueConnectToken({ auth, headers, db, agentId })

describe('connectToken', () => {
	it('signs a five-minute token for the caller’s own thread, verifiable against the JWKS', async () => {
		const { user, headers, organizationId, agentId } = await ownerWithAgent('chat@example.com')
		const { token, agent, name } = await issue(headers, agentId)
		expect(agent).toBe('hare-chat')
		expect(name).toBe(`${agentId}.${user.id}`)
		const jwks = createLocalJWKSet(
			await (await exports.default.fetch('https://hare.test/api/auth/jwks')).json<JSONWebKeySet>(),
		)
		const { payload, protectedHeader } = await jwtVerify(token, jwks, {
			issuer: 'https://hare.test',
			audience: CONNECT_AUDIENCE,
		})
		expect(protectedHeader.alg).toBe('EdDSA')
		expect(payload).toMatchObject({
			sub: user.id,
			oid: organizationId,
			aid: agentId,
			cls: 'hare-chat',
			do: name,
		})
		expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(300)
	})

	it('refuses a signed-out caller', async () => {
		await expect(issue(new Headers(), 'agent-x')).rejects.toMatchObject({ statusCode: 401 })
	})

	it('refuses an agent in another org', async () => {
		const { agentId } = await ownerWithAgent('other-owner@example.com')
		const stranger = await signUp('stranger@example.com')
		await expect(issue(stranger.headers, agentId)).rejects.toMatchObject({ statusCode: 404 })
	})

	it('refuses a paused agent, a suspended org and an org without credit', async () => {
		const a = await ownerWithAgent('suspended-agent@example.com')
		await db.update(agents).set({ status: 'suspended' }).where(eq(agents.id, a.agentId))
		await expect(issue(a.headers, a.agentId)).rejects.toMatchObject({
			statusCode: 403,
			message: 'This agent is paused.',
		})

		const b = await ownerWithAgent('suspended-org@example.com')
		await db
			.update(orgBilling)
			.set({ status: 'suspended' })
			.where(eq(orgBilling.organizationId, b.organizationId))
		await expect(issue(b.headers, b.agentId)).rejects.toMatchObject({
			statusCode: 403,
			message: 'This organization is suspended.',
		})

		const c = await ownerWithAgent('broke@example.com', 0)
		await expect(issue(c.headers, c.agentId)).rejects.toMatchObject({ statusCode: 402 })
	})
})

describe('connectToken for an org without credit', () => {
	/** An org with no credit, an agent on `modelId`, and optionally a key for `keyProvider`. */
	async function brokeOwner(options: { modelId: string; keyProvider?: string }) {
		const owner = await ownerWithAgent(`byok-${crypto.randomUUID()}@example.com`, 0)
		const versionId = `version-${crypto.randomUUID()}`
		await db.insert(agentVersions).values({
			id: versionId,
			agentId: owner.agentId,
			number: 1,
			definition: { name: 'Helper', instructions: 'Help.', model: { id: options.modelId } },
		})
		await db.update(agents).set({ activeVersionId: versionId }).where(eq(agents.id, owner.agentId))
		if (options.keyProvider) {
			await db.insert(orgProviderKeys).values({
				id: `key-${crypto.randomUUID()}`,
				organizationId: owner.organizationId,
				provider: options.keyProvider,
				ciphertext: 'x',
				iv: 'x',
				last4: '1234',
			})
		}
		return owner
	}

	it('signs one when the agent runs on the org’s own provider key', async () => {
		const owner = await brokeOwner({ modelId: 'openai/gpt-5', keyProvider: 'openai' })
		await expect(issue(owner.headers, owner.agentId)).resolves.toMatchObject({ agent: 'hare-chat' })
	})

	it('refuses one without a key', async () => {
		const owner = await brokeOwner({ modelId: 'openai/gpt-5' })
		await expect(issue(owner.headers, owner.agentId)).rejects.toMatchObject({ statusCode: 402 })
	})

	it('refuses one when the key does not cover the agent’s model', async () => {
		const owner = await brokeOwner({ modelId: 'anthropic/claude-sonnet-5', keyProvider: 'openai' })
		await expect(issue(owner.headers, owner.agentId)).rejects.toMatchObject({ statusCode: 402 })
	})

	it('refuses an archived agent as archived, not for the empty balance', async () => {
		const owner = await brokeOwner({ modelId: 'openai/gpt-5', keyProvider: 'openai' })
		await db.update(agents).set({ archivedAt: new Date() }).where(eq(agents.id, owner.agentId))
		await expect(issue(owner.headers, owner.agentId)).rejects.toMatchObject({
			statusCode: 403,
			message: REFUSALS.agent_archived,
		})
	})
})

describe('agents proxy', () => {
	it('passes /agents/* to hare-agents and leaves other paths to the app', async () => {
		const res = await exports.default.fetch('https://hare.test/agents/hare-chat/a.u?hare_token=t')
		expect(await res.json()).toEqual({ agents: '/agents/hare-chat/a.u' })
		const page = await exports.default.fetch('https://hare.test/sign-in')
		expect(page.headers.get('content-type')).toContain('text/html')
	})
})
