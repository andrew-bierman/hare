import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb, loadAgentTurn } from '../src'
import { organization, user } from '../src/auth-schema'
import { agents, agentVersions, contentReports, ledgerEntries, orgBilling } from '../src/schema'

const db = createDb(env.DB)
const orgId = 'org_1'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	await db.insert(user).values({ id: 'user_1', name: 'Ada', email: 'ada@example.com' })
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Ada', slug: 'ada', createdAt: new Date() })
	await db.insert(orgBilling).values({ organizationId: orgId })
})

const entry = (id: string, ref: string) => ({
	id,
	organizationId: orgId,
	kind: 'charge' as const,
	microUsd: -42,
	baseMicroUsd: 34,
	ref,
	meter: 'tokens' as const,
})

describe('migrations', () => {
	it('create every table', async () => {
		const { results } = await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('d1_migrations', '_cf_KV') ORDER BY name",
		).all<{ name: string }>()
		expect(results.map((r) => r.name)).toEqual([
			'account',
			'account_deletions',
			'agent_instances',
			'agent_mcp_server_secrets',
			'agent_run_tools',
			'agent_runs',
			'agent_skills',
			'agent_versions',
			'agent_webhook_endpoints',
			'agents',
			'apple_tokens',
			'content_reports',
			'invitation',
			'jwks',
			'ledger_entries',
			'member',
			'model_catalog',
			'notification_preferences',
			'oauth_access_token',
			'oauth_client',
			'oauth_client_assertion',
			'oauth_client_resource',
			'oauth_consent',
			'oauth_refresh_token',
			'oauth_resource',
			'org_billing',
			'org_provider_keys',
			'organization',
			'push_devices',
			'push_subscriptions',
			'reconcile_runs',
			'session',
			'user',
			'verification',
			'webhook_deliveries',
		])
	})

	it('defaults a new org to a zero balance, 1.25× markup, and voice enabled', async () => {
		const [row] = await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId))
		expect(row).toMatchObject({
			balanceMicroUsd: 0,
			markupBps: 12_500,
			voiceEnabled: true,
			status: 'active',
		})
	})

	it('treats a missing org_billing row as voiceEnabled: true in loadAgentTurn', async () => {
		const orgNoBilling = 'org_no_billing'
		await db
			.insert(organization)
			.values({ id: orgNoBilling, name: 'No Billing', slug: 'no-billing', createdAt: new Date() })
		await db.insert(agents).values({
			id: 'agent_no_billing',
			organizationId: orgNoBilling,
			name: 'Helper',
			templateId: 'assistant',
		})
		const row = await loadAgentTurn(db, 'agent_no_billing')
		expect(row?.voiceEnabled).toBe(true)
		expect(row?.blocked).toBeNull()
	})

	it('names a suspended org before a paused agent as the reason an agent may not run', async () => {
		const id = 'org_blocked'
		await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() })
		await db.insert(orgBilling).values({ organizationId: id })
		await db.insert(agents).values({
			id: 'agent_blocked',
			organizationId: id,
			name: 'Helper',
			templateId: 'assistant',
			status: 'suspended',
		})
		expect((await loadAgentTurn(db, 'agent_blocked'))?.blocked).toEqual({
			code: 'agent_suspended',
			message: 'This agent is paused.',
		})
		await db
			.update(orgBilling)
			.set({ status: 'suspended' })
			.where(eq(orgBilling.organizationId, id))
		expect((await loadAgentTurn(db, 'agent_blocked'))?.blocked).toEqual({
			code: 'org_suspended',
			message: 'This organization is suspended.',
		})
	})
})

describe('ledger_entries', () => {
	it('rejects a second entry with the same ref', async () => {
		await db.insert(ledgerEntries).values(entry('e1', `${orgId}:turn1:0:tokens`))
		await expect(
			db.insert(ledgerEntries).values(entry('e2', `${orgId}:turn1:0:tokens`)),
		).rejects.toThrow()
	})

	it('makes a replayed charge a no-op with ON CONFLICT DO NOTHING', async () => {
		const ref = `${orgId}:turn2:0:tokens`
		const charge = (id: string) =>
			db.insert(ledgerEntries).values(entry(id, ref)).onConflictDoNothing()
		await Promise.all([charge('e3'), charge('e4')])
		const rows = await db.select().from(ledgerEntries).where(eq(ledgerEntries.ref, ref))
		expect(rows).toHaveLength(1)
	})

	it('is append-only', async () => {
		await expect(
			db.update(ledgerEntries).set({ microUsd: 0 }).where(eq(ledgerEntries.id, 'e1')),
		).rejects.toThrow()
		await expect(db.delete(ledgerEntries).where(eq(ledgerEntries.id, 'e1'))).rejects.toThrow()
	})

	it('keeps an org with money history from being deleted', async () => {
		await expect(db.delete(organization).where(eq(organization.id, orgId))).rejects.toThrow()
	})
})

describe('content_reports', () => {
	it('stores a report with open status and defaults', async () => {
		await db.insert(contentReports).values({
			id: 'report_1',
			organizationId: orgId,
			reporterId: 'user_1',
			conversationId: 'a1',
			messageId: 'msg_1',
			reason: 'spam',
			details: 'Promotional link',
		})
		const [row] = await db.select().from(contentReports).where(eq(contentReports.id, 'report_1'))
		expect(row).toMatchObject({
			organizationId: orgId,
			reporterId: 'user_1',
			conversationId: 'a1',
			messageId: 'msg_1',
			reason: 'spam',
			details: 'Promotional link',
			status: 'open',
		})
		expect(row?.createdAt).toBeInstanceOf(Date)
	})

	it('deletes reports with their organization and clears the reporter on user deletion', async () => {
		const tempOrg = 'org_reports_cascade'
		await db
			.insert(organization)
			.values({ id: tempOrg, name: 'Reports', slug: 'reports', createdAt: new Date() })
		const tempUser = 'user_reports_temp'
		await db.insert(user).values({ id: tempUser, name: 'Temp', email: 'temp@example.com' })
		await db.insert(contentReports).values({
			id: 'report_2',
			organizationId: tempOrg,
			reporterId: tempUser,
			conversationId: 'a1',
			messageId: 'msg_2',
			reason: 'abuse',
		})
		await db.delete(user).where(eq(user.id, tempUser))
		const [afterUser] = await db
			.select()
			.from(contentReports)
			.where(eq(contentReports.id, 'report_2'))
		expect(afterUser?.reporterId).toBeNull()
		await db.delete(organization).where(eq(organization.id, tempOrg))
		const rows = await db.select().from(contentReports).where(eq(contentReports.id, 'report_2'))
		expect(rows).toHaveLength(0)
	})
})

describe('agent_versions', () => {
	it('numbers versions uniquely per agent and refuses edits', async () => {
		await db
			.insert(agents)
			.values({ id: 'a1', organizationId: orgId, name: 'Helper', templateId: 'assistant' })
		const [agent] = await db.select().from(agents).where(eq(agents.id, 'a1'))
		expect(agent?.templateVersion).toBe(1)
		const version = { agentId: 'a1', number: 1, definition: { schema: 'hare.agent/v1' } }
		await db.insert(agentVersions).values({ id: 'v1', ...version })
		await expect(db.insert(agentVersions).values({ id: 'v2', ...version })).rejects.toThrow()
		await expect(
			db.update(agentVersions).set({ definition: {} }).where(eq(agentVersions.id, 'v1')),
		).rejects.toThrow()
		const [row] = await db.select().from(agentVersions).where(eq(agentVersions.id, 'v1'))
		expect(row?.definition).toEqual({ schema: 'hare.agent/v1' })
	})
})
