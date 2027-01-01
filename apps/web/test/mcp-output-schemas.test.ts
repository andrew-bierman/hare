// Every registered operation's real output must match the JSON Schema `/mcp` advertises for it.
//
// `/mcp` registers each operation's `output` as its tool `outputSchema`; the MCP SDK converts that with
// zod's output-mode JSON Schema, which closes every object with `additionalProperties: false`. A field an
// operation returns but its schema does not describe therefore makes conforming clients reject the whole
// result ("Structured content does not match the tool's output schema: data/agents/0 must NOT have
// additional properties"), so this runs each operation for real and validates what it returned with the
// SDK's own workerd JSON Schema validator (`fromJsonSchema`). New operations must be sampled here.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	getHareOpenApiSpec,
	invoke,
	type Operation,
	type OperationDeps,
	operations,
	type Principal,
} from '@hare/core'
import { createDb, unlistInstances } from '@hare/data'
import {
	account as accountTable,
	member as memberTable,
	oauthClient,
	oauthConsent,
	user as userTable,
} from '@hare/data/auth-schema'
import { ledgerEntries, modelCatalog, orgBilling, reconcileRuns } from '@hare/data/schema'
import type { WorkflowRunSummary, WorkflowRunView } from '@hare/definition'
import { generatePushSubscriptionKeys } from '@hare/kit'
import { fromJsonSchema, type JsonSchemaType } from '@modelcontextprotocol/server'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { requireMember } from '../src/lib/auth-guards'
import { mcpOutputSchemaFor } from '../src/lib/mcp.server'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const CHAT_MODEL = '@cf/test/schema-chat'
const TTS_MODEL = '@cf/test/schema-tts'
const STT_MODEL = '@cf/test/schema-stt'
const PUSH_ENDPOINT = 'https://push.example.com/sub/mcp-output-schemas'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const fetchedAt = new Date()
	await db
		.insert(modelCatalog)
		.values([
			{
				id: CHAT_MODEL,
				kind: 'chat',
				source: 'workers-ai',
				label: 'Schema Chat',
				price: { input: 100_000, cachedInput: 10_000, output: 300_000 },
				contextWindow: 128_000,
				functionCalling: true,
				efforts: ['none', 'low', 'high'],
				fetchedAt,
			},
			{
				id: TTS_MODEL,
				kind: 'tts',
				source: 'workers-ai',
				label: 'Schema TTS',
				price: { 'per 1k characters': 15_000 },
				voices: ['asteria', 'luna'],
				fetchedAt,
			},
			{
				id: STT_MODEL,
				kind: 'stt',
				source: 'workers-ai',
				label: 'Schema STT',
				price: { 'per audio minute': 7_700 },
				fetchedAt,
			},
		])
		.onConflictDoNothing()
})

/** The operation with this name, so a rename fails loudly instead of silently skipping a sample. */
function op(name: string): Operation {
	const found = operations.find((candidate) => candidate.name === name)
	if (!found) throw new Error(`No operation named "${name}" in the registry.`)
	return found
}

function describeIssues(issues: readonly { message: string; path?: readonly unknown[] }[]) {
	return issues
		.map((issue) => {
			const path = (issue.path ?? [])
				.map((part) =>
					typeof part === 'object' && part !== null && 'key' in part
						? String(part.key)
						: String(part),
				)
				.join('.')
			return path ? `${path}: ${issue.message}` : issue.message
		})
		.join('; ')
}

describe('MCP output schemas', () => {
	it('every registered operation returns output its advertised MCP output schema describes', async () => {
		const { user, headers } = await signUp('mcp-output-schemas@example.com')
		const { organizationId } = await requireMember({ auth, headers })
		await db
			.update(orgBilling)
			.set({ balanceMicroUsd: 10_000_000 })
			.where(eq(orgBilling.organizationId, organizationId))

		const principal: Principal = {
			user: {
				id: user.id,
				name: user.name,
				email: user.email,
				image: user.image ?? null,
			},
			activeOrganizationId: organizationId,
			isPlatformAdmin: () => Promise.resolve(true),
		}
		const workflowRunSummary: WorkflowRunSummary = {
			runId: 'run_schema',
			agentId: 'agent_schema',
			workflow: 'flow',
			status: 'waiting',
			trigger: 'api',
			error: null,
			costMicroUsd: 1_234,
			createdAt: 1,
			endedAt: null,
		}
		const workflowRun: WorkflowRunView = {
			...workflowRunSummary,
			input: 'hello',
			steps: [
				{
					id: 'draft',
					type: 'agent',
					status: 'completed',
					text: '{"ok":true}',
					output: { ok: true },
					error: null,
					costMicroUsd: 1_234,
					startedAt: 1,
					endedAt: 2,
				},
				{
					id: 'review',
					type: 'approval',
					status: 'waiting',
					text: 'Send it?',
					output: null,
					error: null,
					costMicroUsd: 0,
					startedAt: 2,
					endedAt: null,
				},
			],
		}
		const deps: OperationDeps = {
			sendLinkMail: async () => {},
			emailSignIn: {
				status: async () => ({
					enabled: true,
					switchOn: true,
					available: true,
					canSwitch: true,
					linkMinutes: 10,
				}),
				setSwitch: async () => {},
			},
			db,
			mode: 'hosted',
			launched: true,
			hareHosts: [],
			webhookBaseUrl: BASE,
			webhookKek: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
			byokKek: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
			fetch: () => Promise.resolve(new Response('{"data":[]}')),
			getOpenApiSpec: getHareOpenApiSpec,
			vapidPublicKey:
				'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
			signInConfig: {
				mode: 'hosted',
				githubConfigured: true,
				appleConfigured: false,
				emailPasswordEnabled: false,
			},
			signConnectToken: ({ agentId }) =>
				Promise.resolve({
					token: 'connect-token',
					agent: 'hare-chat' as const,
					name: `hare.${agentId}`,
				}),
			runAgent: () =>
				Promise.resolve({
					requestId: 'req_schema',
					status: 'completed',
					text: 'hello',
					output: null,
					model: CHAT_MODEL,
					answeredBy: CHAT_MODEL,
					fallback: false,
					costMicroUsd: 1_234,
				}),
			files: {
				upload: ({ orgId, agentId, filename, mediaType, bytes, origin }) =>
					Promise.resolve({
						id: 'file_11111111-1111-1111-1111-111111111111',
						filename,
						mediaType,
						size: bytes.byteLength,
						url: `${origin}/api/v1/orgs/${orgId}/agents/${agentId}/files/file_11111111-1111-1111-1111-111111111111`,
						workspacePath: `/workspace/uploads/file_11111111-1111-1111-1111-111111111111/${filename}`,
						createdAt: '2026-12-27T00:00:00.000Z',
					}),
				download: () => Promise.resolve(null),
				list: ({ orgId, agentId, origin }) =>
					Promise.resolve([
						{
							id: 'file_11111111-1111-1111-1111-111111111111',
							filename: 'notes.txt',
							mediaType: 'text/plain',
							size: 5,
							url: `${origin}/api/v1/orgs/${orgId}/agents/${agentId}/files/file_11111111-1111-1111-1111-111111111111`,
							workspacePath:
								'/workspace/uploads/file_11111111-1111-1111-1111-111111111111/notes.txt',
							createdAt: '2026-12-27T00:00:00.000Z',
						},
					]),
				delete: ({ fileId }) => Promise.resolve({ deleted: true, id: fileId }),
			},
			readMcpConnections: () =>
				Promise.resolve({
					// A member's instance carries the sign-in URL while authenticating; the operation must
					// never return it.
					servers: [
						{
							name: 'pigeon',
							url: 'https://pigeon.example.com/mcp',
							state: 'authenticating',
							authUrl: 'https://pigeon.example.com/authorize',
							error: null,
						},
						{
							name: 'notes',
							url: 'https://notes.example.com/mcp',
							state: 'ready',
							error: null,
						},
					],
				}) as unknown as ReturnType<NonNullable<OperationDeps['readMcpConnections']>>,
			destroyInstances: async ({ names }) => {
				await unlistInstances(db, names)
				return { destroyed: names.length }
			},
			workflows: {
				start: () => Promise.resolve(workflowRun),
				list: () => Promise.resolve([workflowRunSummary]),
				get: () => Promise.resolve(workflowRun),
				cancel: () => Promise.resolve(workflowRun),
				decideApproval: () => Promise.resolve(workflowRun),
			},
		}

		const samples = new Map<string, unknown>()
		const sample = async (name: string, input?: unknown, orgId?: string) => {
			samples.set(name, await invoke(op(name), deps, principal, input, orgId))
		}

		// Seed the rows the sampled operations read, so every sample carries real rows rather than empties.
		const clientId = `client_${crypto.randomUUID()}`
		await db.insert(oauthClient).values({
			id: crypto.randomUUID(),
			clientId,
			name: 'Schema Client',
			uri: 'https://client.example.com',
			redirectUris: ['http://127.0.0.1:43125/callback'],
			createdAt: new Date(),
			updatedAt: new Date(),
		})
		const consentIds = [crypto.randomUUID(), crypto.randomUUID()]
		await db.insert(oauthConsent).values(
			consentIds.map((id) => ({
				id,
				clientId,
				userId: user.id,
				referenceId: organizationId,
				scopes: ['hare:read'],
				createdAt: new Date(),
				updatedAt: new Date(),
			})),
		)
		const linkedAccountIds = [crypto.randomUUID(), crypto.randomUUID()]
		await db.insert(accountTable).values(
			linkedAccountIds.map((id, index) => ({
				id,
				accountId: `gh_schema_${index}`,
				providerId: index === 0 ? 'github' : 'apple',
				userId: user.id,
				createdAt: new Date(),
				updatedAt: new Date(),
			})),
		)
		await db.insert(reconcileRuns).values({
			id: crypto.randomUUID(),
			windowStart: new Date(Date.now() - 3_600_000),
			windowEnd: new Date(),
			organizationId,
			ledgerBaseMicroUsd: 987,
			gatewayMicroUsd: 987,
			balanceDriftMicroUsd: 0,
			status: 'ok',
			at: new Date(),
			gatewayChecked: true,
		})

		// Session & public.
		await sample('getMe')
		await sample('listConnectedApps')
		await sample('revokeConnectedApp', { consentId: consentIds[1] })
		await sample('listLinkedAccounts')
		await sample('unlinkAccount', { accountId: linkedAccountIds[0] })
		await sample('getLandingData')
		await sample('getSignInConfig')
		await sample('searchOpenApi', { query: 'provider-keys', includeSchemas: true, limit: 5 })

		// Agents.
		await sample(
			'createAgent',
			{
				templateId: 'assistant',
				name: 'Schema Agent',
				modelId: CHAT_MODEL,
				timezone: 'America/New_York',
			},
			organizationId,
		)
		const agentId = z.object({ id: z.string() }).parse(samples.get('createAgent')).id
		await sample('duplicateAgent', { agentId }, organizationId)
		await sample('listAgents', undefined, organizationId)
		await sample('newAgentOptions', undefined, organizationId)
		await sample('setAgentPaused', { agentId, paused: false }, organizationId)
		await sample('setAgentArchived', { agentId, archived: true }, organizationId)
		await sample('listArchivedAgents', undefined, organizationId)
		await sample('setAgentArchived', { agentId, archived: false }, organizationId)
		await sample('runAgent', { agentId, prompt: 'Say hello.' }, organizationId)
		await sample(
			'uploadAgentFile',
			{
				agentId,
				filename: 'notes.txt',
				mediaType: 'text/plain',
				contentBase64: btoa('hello'),
			},
			organizationId,
		)
		await sample('listAgentFiles', { agentId }, organizationId)
		await sample(
			'deleteAgentFile',
			{ agentId, fileId: 'file_11111111-1111-1111-1111-111111111111' },
			organizationId,
		)
		await sample('getMcpConnections', { agentId }, organizationId)

		// Settings & versions.
		await sample('getAgentSettings', { agentId }, organizationId)
		await sample('getAgentDefinition', { agentId }, organizationId)
		await sample('getAgentSettingsSpec', { agentId }, organizationId)

		// Agent skills.
		await sample(
			'saveAgentSkill',
			{
				agentId,
				slug: 'weekly-status',
				title: 'Weekly Status',
				description: 'Draft a concise weekly team status update.',
				body: '1. Summarize shipped work.\n2. List blockers.\n3. List next week goals.',
			},
			organizationId,
		)
		await sample('listAgentSkills', { agentId, status: 'active' }, organizationId)
		await sample('archiveAgentSkill', { agentId, slug: 'weekly-status' }, organizationId)
		const active = z
			.object({ definition: z.record(z.string(), z.unknown()) })
			.parse(samples.get('getAgentDefinition')).definition
		await sample(
			'saveAgentVersion',
			{
				agentId,
				definition: {
					...active,
					model: { ...(active.model as object), fallbackId: CHAT_MODEL },
					voice: {
						...(active.voice as object),
						stt: { model: STT_MODEL },
						tts: { model: TTS_MODEL, speaker: 'luna' },
					},
					workflows: [
						{ name: 'flow', steps: [{ id: 'draft', type: 'agent', prompt: 'Draft it.' }] },
					],
				},
			},
			organizationId,
		)
		await sample('listAgentVersions', { agentId }, organizationId)
		await sample('restoreAgentVersion', { agentId, versionNumber: 2 }, organizationId)

		// Workflow runs (of the workflow saved above).
		const run = { agentId, runId: 'run_schema' }
		await sample('startWorkflowRun', { agentId, workflow: 'flow' }, organizationId)
		await sample('listWorkflowRuns', { agentId }, organizationId)
		await sample('getWorkflowRun', run, organizationId)
		await sample('cancelWorkflowRun', run, organizationId)
		await sample(
			'decideWorkflowApproval',
			{ ...run, stepId: 'review', approved: true },
			organizationId,
		)

		// MCP connections.
		await sample('getMcpConnections', { agentId }, organizationId)
		await sample('getMcpServerSecretStatus', { agentId, serverName: 'pigeon' }, organizationId)
		await sample(
			'setMcpServerSecret',
			{
				agentId,
				serverName: 'pigeon',
				headerName: 'Authorization',
				secret: 'Bearer schema-secret',
			},
			organizationId,
		)
		await sample('getMcpServerSecretStatus', { agentId, serverName: 'pigeon' }, organizationId)
		await sample('clearMcpServerSecret', { agentId, serverName: 'pigeon' }, organizationId)

		// BYOK provider keys & gateways.
		await sample(
			'checkProviderConnection',
			{
				orgId: organizationId,
				provider: 'cfgateway',
				apiKey: 'sk-schema-byok-1111',
				gatewayId: 'tern',
				baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/tern/compat',
			},
			organizationId,
		)
		await sample(
			'addOrgProviderKey',
			{
				orgId: organizationId,
				provider: 'cfgateway',
				apiKey: 'sk-schema-byok-1111',
				gatewayId: 'tern',
				baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/tern/compat',
			},
			organizationId,
		)
		await sample('listOrgProviderKeys', { orgId: organizationId }, organizationId)
		await sample(
			'listOrgProviderModels',
			{ orgId: organizationId, provider: 'cfgateway' },
			organizationId,
		)
		await sample(
			'testOrgProviderKey',
			{ orgId: organizationId, provider: 'cfgateway' },
			organizationId,
		)
		await sample(
			'rotateOrgProviderKey',
			{
				orgId: organizationId,
				provider: 'cfgateway',
				apiKey: 'sk-schema-byok-2222',
			},
			organizationId,
		)
		await sample(
			'deleteOrgProviderKey',
			{ orgId: organizationId, provider: 'cfgateway' },
			organizationId,
		)

		// Webhooks.
		await sample('getWebhookEndpoint', { agentId }, organizationId)
		await sample('createOrRotateWebhookEndpoint', { agentId }, organizationId)
		await sample('setWebhookEndpointEnabled', { agentId, enabled: false }, organizationId)
		await sample('deleteWebhookEndpoint', { agentId }, organizationId)

		// Export / import.
		await sample('exportAgent', { agentId }, organizationId)
		const exported = samples.get('exportAgent')
		await sample('previewImport', { definition: exported }, organizationId)
		await sample('importAgent', { definition: exported }, organizationId)

		// Deleting the agent last: every sample above still needs it.
		await sample(
			'createAgent',
			{
				templateId: 'assistant',
				name: 'Schema Agent to delete',
				modelId: CHAT_MODEL,
				timezone: 'America/New_York',
			},
			organizationId,
		)
		const deletableId = z.object({ id: z.string() }).parse(samples.get('createAgent')).id
		await sample('deleteAgent', { agentId: deletableId }, organizationId)

		// Members & invites.
		await sample('listMembersAndInvites', undefined, organizationId)
		await sample('createInviteLink', undefined, organizationId)
		const invitationId = z.object({ id: z.string() }).parse(samples.get('createInviteLink')).id
		await sample('createInviteLink', undefined, organizationId)
		const secondInvitationId = z
			.object({ id: z.string() })
			.parse(samples.get('createInviteLink')).id
		await sample('inviteByEmail', { email: 'schema-invitee@example.com' }, organizationId)
		await sample('revokeInvite', { invitationId }, organizationId)
		await sample('acceptInvite', { invitationId: secondInvitationId })
		const now = new Date()
		await db.insert(userTable).values([
			{
				id: 'schema_member_user',
				name: 'Schema Member',
				email: 'schema-member@example.com',
				emailVerified: true,
				createdAt: now,
				updatedAt: now,
			},
			{
				id: 'schema_second_owner_user',
				name: 'Schema Second Owner',
				email: 'schema-second-owner@example.com',
				emailVerified: true,
				createdAt: now,
				updatedAt: now,
			},
		])
		await db.insert(memberTable).values([
			{
				id: 'member_schema_1',
				organizationId,
				userId: 'schema_member_user',
				role: 'member',
				createdAt: now,
			},
			{
				id: 'member_schema_owner',
				organizationId,
				userId: 'schema_second_owner_user',
				role: 'owner',
				createdAt: now,
			},
		])
		await sample('changeMemberRole', { memberId: 'member_schema_1', role: 'admin' }, organizationId)
		await sample('removeMember', { memberId: 'member_schema_1' }, organizationId)

		// Usage & platform admin.
		await db.insert(ledgerEntries).values([
			{
				id: crypto.randomUUID(),
				organizationId,
				kind: 'grant',
				microUsd: 10_000_000,
				ref: `grant:${crypto.randomUUID()}`,
				at: new Date(Date.now() - 7_200_000),
			},
			{
				id: crypto.randomUUID(),
				organizationId,
				kind: 'charge',
				microUsd: -1_234,
				baseMicroUsd: 987,
				ref: `${organizationId}:turn_schema:1:tokens`,
				agentId,
				turnId: 'turn_schema',
				step: 1,
				meter: 'tokens',
				model: CHAT_MODEL,
				fallback: false,
				credential: 'credits',
				costSource: 'catalog',
				at: new Date(Date.now() - 3_600_000),
			},
		])
		await sample('getUsageSummary', {}, organizationId)
		await sample('setOrgTimezone', { timezone: 'America/New_York' }, organizationId)
		await sample('getActivity', { days: 7 }, organizationId)
		await sample('getDailySpend', { days: 7 }, organizationId)
		await sample('listLedgerEntries', {}, organizationId)
		await sample('listAdminOrgs')
		await sample('listAdminReconcileRuns')
		await sample('grantCredits', { orgId: organizationId, amountUsd: '5' })
		await sample('setOrgCaps', { orgId: organizationId, dailyCapUsd: '10', markupBps: 12_500 })
		await sample('setOrgSuspended', { orgId: organizationId, suspended: false })
		await sample('setOrgVoice', { orgId: organizationId, enabled: true })
		await sample('getEmailSignInSettings')
		await sample('setEmailSignIn', { enabled: true })

		// APNs devices & notification preferences.
		await sample('listPushDevices')
		await sample('registerPushDevice', { token: 'a'.repeat(64), platform: 'ios' })
		await sample('getNotificationPreferences')
		await sample('updateNotificationPreferences', {
			runCompleted: false,
			approvalRequired: true,
			scheduledTaskFailed: true,
			quietHoursEnabled: true,
		})
		await sample('unregisterPushDevice', { token: 'a'.repeat(64) })

		// Web Push.
		const pushKeys = await generatePushSubscriptionKeys()
		await sample('getPushStatus')
		await sample('subscribePush', {
			endpoint: PUSH_ENDPOINT,
			p256dh: pushKeys.p256dh,
			auth: pushKeys.auth,
		})
		await sample('setPushPreference', { preview: true })
		await sample('unsubscribePush', { endpoint: PUSH_ENDPOINT })

		// Catalog.
		await sample('listMcpCatalog', { q: 'openmemory', limit: 5 })

		// Moderation.
		await sample('reportMessage', {
			messageId: 'msg_schema_report',
			conversationId: agentId,
			reason: 'other',
		})

		// Credential minting (excluded from `/mcp`, still registered and still contract-checked).
		await sample('createConnectToken', { agentId })
		await invoke(
			op('addOrgProviderKey'),
			deps,
			principal,
			{ orgId: organizationId, provider: 'google', apiKey: 'AIza-schema-byok-1111' },
			organizationId,
		)
		await sample('createLiveSession', { agentId })

		// Leave last among org-scoped samples because it removes the principal from the test org.
		await sample('leaveOrganization', undefined, organizationId)

		// Account deletion is excluded from `/mcp`; sample it last because it deletes the user.
		await sample('deleteAccount')

		expect(
			operations
				.filter((candidate) => !samples.has(candidate.name))
				.map((candidate) => candidate.name),
			'operations without a sample output',
		).toEqual([])

		const problems: string[] = []
		const acceptedExtraKeys: string[] = []
		for (const operation of operations) {
			const outputSchema = mcpOutputSchemaFor(operation)
			if (!outputSchema) {
				problems.push(`${operation.name}: declares no output schema`)
				continue
			}
			// The same conversion the MCP SDK applies to a tool's `outputSchema` for `tools/list`.
			// (`as`: the SDK types JSON Schema against its own zod copy; the emitted document is identical.)
			const advertised = z.toJSONSchema(outputSchema, {
				io: 'output',
				target: 'draft-2020-12',
			}) as JsonSchemaType
			const validator = fromJsonSchema(advertised)
			const value = samples.get(operation.name)
			const result = await validator['~standard'].validate(value)
			if (result.issues) problems.push(`${operation.name}: ${describeIssues(result.issues)}`)

			// Prove the advertised schema is closed: one unexpected root property must be rejected.
			if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
				const extra = await validator['~standard'].validate({ ...value, unexpectedKey: true })
				if (!extra.issues) acceptedExtraKeys.push(operation.name)
			}
		}
		expect(problems, 'operations whose output does not match their MCP output schema').toEqual([])
		expect(acceptedExtraKeys, 'operations whose MCP output schema allows extra properties').toEqual(
			[],
		)
	})
})
