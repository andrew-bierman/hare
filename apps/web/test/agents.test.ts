import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createAgentOp,
	getAgentDefinitionOp,
	getAgentSettingsOp,
	getAgentSettingsSpecOp,
	invoke,
	listAgentsOp,
	newAgentOptionsOp,
	type Principal,
	saveAgentVersionOp,
} from '@hare/core'
import { addOrgProviderKey, createDb, revokeOrgProviderKey } from '@hare/data'
import { agents, agentVersions, modelCatalog } from '@hare/data/schema'
import { MCP_TRANSPORT_TYPES, mcpUrlProblem } from '@hare/definition'
import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit/browser'
import { LIVE_CAPABILITIES, offeredTemplates } from '@hare/templates'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fixture from '../../../packages/kit/test/fixtures/workers-ai-models.json'
import { requireMember } from '../src/lib/auth-guards'
import {
	milestoneMode,
	milestoneNamesText,
	setMilestoneMode,
	setMilestoneNames,
} from '../src/lib/sub-agent-milestones'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const MODEL = '@cf/test/priced-tools'
const EFFORT_MODEL = '@cf/test/thinks'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const fetchedAt = new Date()
	const price = { input: 100_000, cachedInput: 10_000, output: 300_000 }
	await db.insert(modelCatalog).values([
		{
			id: MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Priced',
			price,
			functionCalling: true,
			fetchedAt,
		},
		// Not offered: unpriced, and priced without tool calling.
		{
			id: '@cf/test/unpriced',
			kind: 'chat',
			source: 'workers-ai',
			label: 'Unpriced',
			functionCalling: true,
			fetchedAt,
		},
		{
			id: EFFORT_MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Thinks',
			price,
			functionCalling: true,
			efforts: ['none', 'low', 'high'],
			fetchedAt,
		},
		{
			id: '@cf/test/aura',
			kind: 'tts',
			source: 'workers-ai',
			label: 'Aura',
			price: { 'per 1k characters': 15_000 },
			voices: ['asteria', 'luna'],
			fetchedAt,
		},
		{
			id: '@cf/test/flux',
			kind: 'stt',
			source: 'workers-ai',
			label: 'Flux',
			price: { 'per audio minute': 7_700 },
			fetchedAt,
		},
		{
			id: '@cf/test/no-tools',
			kind: 'chat',
			source: 'workers-ai',
			label: 'No tools',
			price,
			fetchedAt,
		},
	])
})

async function owner(email: string) {
	const user = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: user.headers })
	const principal: Principal = {
		user: {
			id: user.user.id,
			name: user.user.name,
			email: user.user.email,
			image: user.user.image ?? null,
		},
		isPlatformAdmin: async () => false,
	}
	return { ...user, organizationId, principal }
}

const asPrincipal = (user: {
	id: string
	name: string
	email: string
	image?: string | null
}): Principal => ({
	user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
	isPlatformAdmin: async () => false,
})

const input = (modelId = MODEL) => ({ templateId: 'assistant', name: 'Helper', modelId })

describe('agents', () => {
	it('creates an agent with its first version from the template and lists it', async () => {
		const { principal, organizationId, user } = await owner('create@example.com')
		const { id } = await invoke(createAgentOp, { db }, principal, input(), organizationId)
		const listed = await invoke(listAgentsOp, { db }, principal, undefined, organizationId)
		expect(listed.role).toBe('owner')
		expect(listed.agents).toEqual([
			expect.objectContaining({
				id,
				name: 'Helper',
				templateId: 'assistant',
				status: 'active',
				modelId: MODEL,
			}),
		])
		const [version] = await db.select().from(agentVersions).where(eq(agentVersions.agentId, id))
		expect(version).toMatchObject({ number: 1, createdBy: user.id })
		expect(version?.definition).toMatchObject({ name: 'Helper', model: { id: MODEL } })
	})

	it('lets only owners and admins create', async () => {
		const { organizationId } = await owner('boss@example.com')
		const joiner = await signUp('joiner@example.com')
		await auth.api.addMember({ body: { organizationId, userId: joiner.user.id, role: 'member' } })
		const joinerPrincipal = asPrincipal(joiner.user)
		await expect(
			invoke(createAgentOp, { db }, joinerPrincipal, input(), organizationId),
		).rejects.toThrow('Your role cannot do this.')
		// Members still see the list.
		expect(
			(await invoke(listAgentsOp, { db }, joinerPrincipal, undefined, organizationId)).role,
		).toBe('member')
	})

	it('denies non-members and missing principals', async () => {
		const { organizationId } = await owner('guarded-org@example.com')
		const outsider = await signUp('non-member@example.com')
		const outsiderPrincipal = asPrincipal(outsider.user)
		await expect(
			invoke(listAgentsOp, { db }, outsiderPrincipal, undefined, organizationId),
		).rejects.toThrow('Not a member of this organization.')
		await expect(
			invoke(createAgentOp, { db }, outsiderPrincipal, input(), organizationId),
		).rejects.toThrow('Not a member of this organization.')
		await expect(invoke(listAgentsOp, { db }, null, undefined, organizationId)).rejects.toThrow(
			'Sign in first.',
		)
		await expect(invoke(createAgentOp, { db }, null, input(), organizationId)).rejects.toThrow(
			'Sign in first.',
		)
	})

	it('rejects a model that is not offered', async () => {
		const { principal, organizationId } = await owner('model@example.com')
		for (const modelId of ['@cf/test/unpriced', '@cf/test/no-tools', '@cf/test/missing'])
			await expect(
				invoke(createAgentOp, { db }, principal, input(modelId), organizationId),
			).rejects.toThrow('That chat model is not offered.')
	})

	it('scopes the list to the active org', async () => {
		const a = await owner('org-a@example.com')
		const b = await owner('org-b@example.com')
		await invoke(
			createAgentOp,
			{ db },
			a.principal,
			{ ...input(), name: 'Only A' },
			a.organizationId,
		)
		const names = (
			await invoke(listAgentsOp, { db }, b.principal, undefined, b.organizationId)
		).agents.map((x) => x.name)
		expect(names).not.toContain('Only A')
	})

	it('offers only templates whose capabilities are live, and refuses the rest', async () => {
		const { principal, organizationId } = await owner('templates@example.com')
		const options = await invoke(newAgentOptionsOp, { db }, principal, undefined, organizationId)
		expect(options.templates.map((t) => t.id)).toEqual(
			offeredTemplates(LIVE_CAPABILITIES).map((t) => t.id),
		)
		expect(options.models.map((m) => m.id)).toEqual([MODEL, EFFORT_MODEL])

		const live = new Set(['chat'] as const)
		expect(
			(await invoke(newAgentOptionsOp, { db, live }, principal, undefined, organizationId))
				.templates,
		).toEqual([])
		await expect(
			invoke(createAgentOp, { db, live }, principal, input(), organizationId),
		).rejects.toThrow('That template is not offered.')
	})

	it('refreshes an empty catalog on demand when reading new agent options', async () => {
		const { principal, organizationId } = await owner('catalog-on-demand@example.com')
		const savedRows = await db.select().from(modelCatalog)
		await db.delete(modelCatalog)
		const models = vi.fn(async ({ task }: { task: string }) =>
			(fixture as Array<{ task?: { name?: string } }>).filter((e) => e.task?.name === task),
		)
		try {
			const options = await invoke(
				newAgentOptionsOp,
				{ db, ai: { models } },
				principal,
				undefined,
				organizationId,
			)
			expect(models).toHaveBeenCalledTimes(3) // chat, tts, stt
			expect(options.models.length).toBeGreaterThan(0)
			// Second read hits the fresh catalog without fetching again.
			await invoke(newAgentOptionsOp, { db, ai: { models } }, principal, undefined, organizationId)
			expect(models).toHaveBeenCalledTimes(3)
		} finally {
			await db.delete(modelCatalog)
			await db.insert(modelCatalog).values(savedRows)
		}
	})
})

describe('agent settings', () => {
	/** An owner's new agent, and its definition edited onto the test catalog. */
	async function seeded(email: string) {
		const o = await owner(email)
		const { id } = await invoke(createAgentOp, { db }, o.principal, input(), o.organizationId)
		const { definition } = await invoke(
			getAgentSettingsOp,
			{ db },
			o.principal,
			{ agentId: id },
			o.organizationId,
		)
		const def = {
			...definition,
			model: { ...definition.model, fallbackId: MODEL },
			voice: {
				...definition.voice,
				stt: { model: '@cf/test/flux' },
				tts: { model: '@cf/test/aura', speaker: 'luna' },
			},
		}
		const save = (definition: unknown, principal = o.principal, orgId = o.organizationId) =>
			invoke(
				saveAgentVersionOp,
				{ db, hareHosts: ['hare.example.com'] },
				principal,
				{ agentId: id, definition },
				orgId,
			)
		const readSettings = (principal = o.principal, orgId = o.organizationId) =>
			invoke(getAgentSettingsOp, { db }, principal, { agentId: id }, orgId)
		return { ...o, id, def, save, readSettings }
	}

	it('calls a failed save a conflict only when another save took the version number', async () => {
		const { id, def, save, principal, organizationId } = await seeded('save-failure@example.com')
		const raced = await Promise.allSettled([save(def), save(def), save(def)])
		const lost = raced.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []))
		expect(lost.length).toBeLessThan(3)
		for (const error of lost) expect(error).toMatchObject({ status: 'CONFLICT' })

		// "Reload and try again" would be wrong advice when the database is what failed.
		const down = createDb(env.DB)
		down.batch = () => Promise.reject(new Error('D1 is down'))
		await expect(
			invoke(
				saveAgentVersionOp,
				{ db: down },
				principal,
				{ agentId: id, definition: def },
				organizationId,
			),
		).rejects.toThrow('D1 is down')
	})

	it('saves a new immutable version, makes it active and shows the effort actually sent', async () => {
		const { id, def, save, readSettings } = await seeded('settings@example.com')
		const saved = await save({ ...def, name: 'Renamed', model: { ...def.model, id: EFFORT_MODEL } })
		expect(saved.versionNumber).toBe(2)
		const versions = await db.select().from(agentVersions).where(eq(agentVersions.agentId, id))
		expect(versions.map((v) => v.number).sort()).toEqual([1, 2])
		const after = await readSettings()
		expect(after.agent).toMatchObject({ name: 'Renamed', versionNumber: 2 })
		expect(after.canEdit).toBe(true)
		// A model that lists efforts is sent an explicit level; one that lists none sends nothing (L1).
		expect(after.sent).toEqual({ model: 'low', fallback: 'provider-default' })
		await save({ ...def, model: { ...def.model, id: EFFORT_MODEL, reasoningEffort: 'high' } })
		expect((await readSettings()).sent.model).toBe('high')
	})

	it('reads active definition and server-built settings spec for an agent', async () => {
		const { principal, organizationId, id } = await seeded('settings-spec@example.com')
		const definition = await invoke(
			getAgentDefinitionOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		expect(definition.agent).toMatchObject({ id, name: 'Helper', versionNumber: 1 })
		expect(definition.canEdit).toBe(true)

		const spec = await invoke(
			getAgentSettingsSpecOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		expect(spec.agent).toMatchObject({ id, name: 'Helper', versionNumber: 1 })
		expect(spec.canEdit).toBe(true)
		expect(spec.spec.root).toBeTruthy()
		expect(spec.spec.state.definition).toEqual(definition.definition)

		const mcpServers = spec.spec.elements['mcp.servers']
		expect(mcpServers?.type).toBe('ListEditor')
		const itemFields = mcpServers?.props.itemFields as Array<{
			key: string
			kind: string
			options?: string[]
		}>
		expect(itemFields.find((f) => f.key === 'transport')).toEqual({
			key: 'transport',
			label: 'Transport',
			kind: 'choice',
			options: [...MCP_TRANSPORT_TYPES],
		})
	})

	it('populates sibling org agents in the subAgents settings spec field and excludes self', async () => {
		const { principal, organizationId, id } = await seeded('settings-subagents@example.com')
		const sibling = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ ...input(), name: 'Specialist' },
			organizationId,
		)

		const spec = await invoke(
			getAgentSettingsSpecOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)

		const subAgentsField = spec.spec.elements['subAgents.agents']
		expect(subAgentsField?.type).toBe('ListEditor')
		const itemFields = subAgentsField?.props.itemFields as Array<{
			key: string
			label: string
			kind: string
			options?: string[]
		}>
		expect(itemFields).toEqual([
			{
				key: 'agentId',
				label: 'Agent',
				kind: 'choice',
				options: [sibling.id],
			},
			{
				key: 'mode',
				label: 'Mode',
				kind: 'choice',
				options: ['wait', 'background'],
			},
		])
		const footer = spec.spec.elements['section-tools-2']?.props.footer as string
		expect(footer).toContain(`Specialist (${sibling.id})`)
		expect(footer).not.toContain(id)
	})

	it('normalizes blank tracing.endpoint strings from native text fields to null on save', async () => {
		const { principal, organizationId, id, def, save } = await seeded(
			'settings-tracing-blank@example.com',
		)
		const saved = await save({
			...def,
			tracing: {
				enabled: true,
				endpoint: '  https://otel.example.com/v1/traces  ',
				content: false,
			},
		})
		expect(saved.versionNumber).toBe(2)

		const cleared = await save({
			...def,
			tracing: { enabled: true, endpoint: '   ', content: false },
		})
		expect(cleared.versionNumber).toBe(3)

		const spec = await invoke(
			getAgentSettingsSpecOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		expect(spec.spec.state.definition.tracing.endpoint).toBeNull()
		expect(spec.spec.elements['tracing.endpoint']?.type).toBe('TextField')
	})

	it('persists MCP server transport and exposes it in the settings spec', async () => {
		const { principal, organizationId, id, def, save } = await seeded(
			'settings-mcp-transport@example.com',
		)
		for (const transport of MCP_TRANSPORT_TYPES) {
			await save({
				...def,
				mcp: {
					...def.mcp,
					servers: [
						{
							name: 'github',
							url: 'https://mcp.example.com/mcp',
							transport,
							approval: 'auto',
						},
					],
				},
			})
			const definition = await invoke(
				getAgentDefinitionOp,
				{ db },
				principal,
				{ agentId: id },
				organizationId,
			)
			expect(definition.definition.mcp.servers[0]?.transport).toBe(transport)
		}
	})

	it('lets members read but not save', async () => {
		const { organizationId, id, def, save, readSettings } = await seeded(
			'settings-boss@example.com',
		)
		const joiner = await signUp('settings-member@example.com')
		await auth.api.addMember({ body: { organizationId, userId: joiner.user.id, role: 'member' } })
		const joinerPrincipal = asPrincipal(joiner.user)
		const read = await readSettings(joinerPrincipal)
		expect(read.canEdit).toBe(false)
		expect(
			(await invoke(getAgentDefinitionOp, { db }, joinerPrincipal, { agentId: id }, organizationId))
				.canEdit,
		).toBe(false)
		expect(
			(
				await invoke(
					getAgentSettingsSpecOp,
					{ db },
					joinerPrincipal,
					{ agentId: id },
					organizationId,
				)
			).canEdit,
		).toBe(false)
		await expect(save(def, joinerPrincipal)).rejects.toThrow('Your role cannot do this.')
	})

	it('denies non-members and missing principals across settings operations', async () => {
		const { organizationId, id, def } = await seeded('settings-guard@example.com')
		const outsider = await signUp('settings-outsider@example.com')
		const outsiderPrincipal = asPrincipal(outsider.user)
		const readCases = [
			() => invoke(getAgentSettingsOp, { db }, outsiderPrincipal, { agentId: id }, organizationId),
			() =>
				invoke(getAgentDefinitionOp, { db }, outsiderPrincipal, { agentId: id }, organizationId),
			() =>
				invoke(getAgentSettingsSpecOp, { db }, outsiderPrincipal, { agentId: id }, organizationId),
		]
		for (const call of readCases) {
			await expect(call()).rejects.toThrow('Not a member of this organization.')
		}
		const anonCases = [
			() => invoke(getAgentSettingsOp, { db }, null, { agentId: id }, organizationId),
			() => invoke(getAgentDefinitionOp, { db }, null, { agentId: id }, organizationId),
			() => invoke(getAgentSettingsSpecOp, { db }, null, { agentId: id }, organizationId),
		]
		for (const call of anonCases) {
			await expect(call()).rejects.toThrow('Sign in first.')
		}
		await expect(
			invoke(
				saveAgentVersionOp,
				{ db, hareHosts: ['hare.example.com'] },
				outsiderPrincipal,
				{ agentId: id, definition: def },
				organizationId,
			),
		).rejects.toThrow('Not a member of this organization.')
		await expect(
			invoke(
				saveAgentVersionOp,
				{ db, hareHosts: ['hare.example.com'] },
				null,
				{ agentId: id, definition: def },
				organizationId,
			),
		).rejects.toThrow('Sign in first.')
	})

	it('rejects models, efforts, speakers and MCP URLs the platform does not offer', async () => {
		const { def, save } = await seeded('settings-bad@example.com')
		const bad: [unknown, string][] = [
			[{ ...def, model: { ...def.model, id: '@cf/test/unpriced' } }, 'chat model is not offered'],
			[{ ...def, model: { ...def.model, fallbackId: '@cf/test/no-tools' } }, 'fallback model'],
			[{ ...def, model: { ...def.model, reasoningEffort: 'high' } }, 'does not take reasoning'],
			[
				{ ...def, voice: { ...def.voice, tts: { model: '@cf/test/aura', speaker: 'zeus' } } },
				'no voice',
			],
			[{ ...def, voice: { ...def.voice, stt: { model: '@cf/test/aura' } } }, 'speech-to-text'],
			[
				{ ...def, mcp: { ...def.mcp, servers: [{ name: 'x', url: 'https://10.0.0.1/mcp' }] } },
				'IP',
			],
			[{ ...def, unknownKey: 1 }, 'Unrecognized key'],
		]
		for (const [definition, message] of bad) await expect(save(definition)).rejects.toThrow(message)
		const hosted = {
			hareHosts: ['hare.biermancollective.com', 'hare-agents.biermancollective.com'],
		}
		expect(
			mcpUrlProblem('https://mcp.hare.example.com/x', { hareHosts: ['hare.example.com'] }),
		).toMatch('hare')
		expect(mcpUrlProblem('https://localhost/x', { hareHosts: ['hare.example.com'] })).toMatch(
			'public',
		)
		expect(mcpUrlProblem('http://mcp.example.org/x', { hareHosts: ['hare.example.com'] })).toMatch(
			'https',
		)
		expect(
			mcpUrlProblem('https://mcp.example.org/sse', { hareHosts: ['hare.example.com'] }),
		).toBeNull()
		expect(mcpUrlProblem('https://pigeon.biermancollective.com/mcp', hosted)).toBeNull()
		expect(mcpUrlProblem('https://hare.biermancollective.com/mcp', hosted)).toMatch('hare')
		expect(mcpUrlProblem('https://hare-agents.biermancollective.com/mcp', hosted)).toMatch('hare')
		expect(
			mcpUrlProblem('https://api.cloudflare.com/client/v4', { hareHosts: ['hare.test'] }),
		).toMatch('hare')
		expect(mcpUrlProblem('https://[::1]/mcp', { hareHosts: ['hare.test'] })).toMatch('IP')
	})

	it('rejects OTLP endpoint credentials on save and masks any stored credentials in API responses', async () => {
		const { principal, organizationId, id, def, save } = await seeded('settings-otlp@example.com')
		await expect(
			save({
				...def,
				tracing: {
					enabled: true,
					endpoint: 'https://user:pass@otel.example.com/v1/traces',
					content: false,
				},
			}),
		).rejects.toThrow('credentials')
		await expect(
			save({
				...def,
				tracing: {
					enabled: true,
					endpoint: 'https://otel.example.com/v1/traces?token=supersecret',
					content: false,
				},
			}),
		).rejects.toThrow('query string')

		const [agentRow] = await db
			.select({ createdBy: agents.createdBy })
			.from(agents)
			.where(eq(agents.id, id))
			.limit(1)
		const credentialed =
			'https://user:my-pass@otel.example.com/v1/traces?token=supersecret&dataset=prod'
		const legacyVersionId = `agv_${crypto.randomUUID()}`
		await db.insert(agentVersions).values({
			id: legacyVersionId,
			agentId: id,
			number: 99,
			definition: {
				...def,
				tracing: { enabled: true, endpoint: credentialed, content: false },
			},
			createdBy: agentRow.createdBy,
			createdAt: new Date(),
		})
		await db.update(agents).set({ activeVersionId: legacyVersionId }).where(eq(agents.id, id))

		const settingsRes = await invoke(
			getAgentSettingsOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		const defRes = await invoke(
			getAgentDefinitionOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		expect(settingsRes.definition.tracing.endpoint).toBe(
			'https://***:***@otel.example.com/v1/traces?token=***&dataset=prod',
		)
		expect(defRes.definition.tracing.endpoint).toBe(
			'https://***:***@otel.example.com/v1/traces?token=***&dataset=prod',
		)
		expect(JSON.stringify(settingsRes.definition.tracing)).not.toContain('my-pass')
		expect(JSON.stringify(settingsRes.definition.tracing)).not.toContain('supersecret')
	})

	it('rejects self, unknown, other-org, paused and duplicate sub-agent ids on save', async () => {
		const { principal, organizationId, id, def, save } = await seeded('settings-sub@example.com')
		const other = await seeded('settings-sub-other@example.com')
		const buddy = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ templateId: 'assistant', name: 'Buddy', modelId: MODEL },
			organizationId,
		)
		const suspended = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ templateId: 'assistant', name: 'Paused', modelId: MODEL },
			organizationId,
		)
		await db.update(agents).set({ status: 'suspended' }).where(eq(agents.id, suspended.id))

		await expect(
			save({ ...def, subAgents: { ...def.subAgents, agents: [{ agentId: id, mode: 'wait' }] } }),
		).rejects.toThrow('cannot delegate to itself')
		await expect(
			save({
				...def,
				subAgents: { ...def.subAgents, agents: [{ agentId: 'missing-id', mode: 'wait' }] },
			}),
		).rejects.toThrow('not an agent in this organization')
		await expect(
			save({
				...def,
				subAgents: { ...def.subAgents, agents: [{ agentId: other.id, mode: 'wait' }] },
			}),
		).rejects.toThrow('not an agent in this organization')
		await expect(
			save({
				...def,
				subAgents: { ...def.subAgents, agents: [{ agentId: suspended.id, mode: 'wait' }] },
			}),
		).rejects.toThrow('paused')
		await expect(
			save({
				...def,
				subAgents: {
					...def.subAgents,
					agents: [
						{ agentId: buddy.id, mode: 'wait' },
						{ agentId: buddy.id, mode: 'background' },
					],
				},
			}),
		).rejects.toThrow('only be added once')

		const saved = await save({
			...def,
			subAgents: { ...def.subAgents, agents: [{ agentId: buddy.id, mode: 'background' }] },
		})
		expect(saved.versionNumber).toBe(2)
		expect(organizationId).toBeTruthy()
	})

	it('round-trips sub-agent milestone names and mode with narrate as the default', () => {
		const entry = { agentId: 'agent_buddy', mode: 'background' as const }
		expect(milestoneMode(entry)).toBe('narrate')
		expect(milestoneNamesText(entry)).toBe('')

		const named = setMilestoneNames(entry, ' research, draft,\n done ')
		expect(named).toEqual({
			agentId: 'agent_buddy',
			mode: 'background',
			milestones: { names: ['research', 'draft', 'done'], mode: 'narrate' },
		})
		expect(milestoneNamesText(named)).toBe('research, draft, done')
		// Formatting the stored names back into the input and parsing again is a no-op.
		expect(setMilestoneNames(named, milestoneNamesText(named))).toEqual(named)

		const reacted = setMilestoneMode(named, 'react')
		expect(milestoneMode(reacted)).toBe('react')
		expect(setMilestoneNames(reacted, 'only').milestones).toEqual({
			names: ['only'],
			mode: 'react',
		})
		expect(setMilestoneNames(reacted, ' ,\n ').milestones).toEqual({ names: [], mode: 'react' })

		const preset = setMilestoneMode(entry, 'react')
		expect(preset.milestones).toEqual({ names: [], mode: 'react' })
		expect(setMilestoneNames(preset, 'a, b').milestones).toEqual({
			names: ['a', 'b'],
			mode: 'react',
		})
		// Entries without milestones stay untouched until their controls are edited.
		expect(entry).toEqual({ agentId: 'agent_buddy', mode: 'background' })
	})

	it('saves sub-agent milestones with their mode and leaves other entries intact', async () => {
		const { principal, organizationId, def, save, readSettings } = await seeded(
			'settings-milestones@example.com',
		)
		const buddy = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ templateId: 'assistant', name: 'Milestones Buddy', modelId: MODEL },
			organizationId,
		)
		const waiting = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ templateId: 'assistant', name: 'Waiting Buddy', modelId: MODEL },
			organizationId,
		)
		const waitEntry = { agentId: waiting.id, mode: 'wait' as const }
		const defaulted = setMilestoneNames(
			{ agentId: buddy.id, mode: 'background' as const },
			'plan, ship',
		)
		expect(defaulted.milestones).toEqual({ names: ['plan', 'ship'], mode: 'narrate' })

		await save({
			...def,
			subAgents: { ...def.subAgents, agents: [waitEntry, defaulted] },
		})
		const stored = (await readSettings()).definition.subAgents.agents
		const storedBuddy = stored.find((e) => e.agentId === buddy.id)
		const storedWait = stored.find((e) => e.agentId === waiting.id)
		expect(storedWait).toEqual(waitEntry)
		expect(storedWait?.milestones).toBeUndefined()
		expect(storedBuddy).toEqual(defaulted)
		if (!storedBuddy) throw new Error('missing milestone sub-agent entry')

		// Round-trip the form input, switch the mode to react, and save a new version.
		expect(setMilestoneNames(storedBuddy, milestoneNamesText(storedBuddy))).toEqual(storedBuddy)
		const reacted = setMilestoneMode(storedBuddy, 'react')
		await save({
			...def,
			subAgents: { ...def.subAgents, agents: [waitEntry, reacted] },
		})
		const afterReact = (await readSettings()).definition.subAgents.agents
		expect(afterReact).toEqual([
			waitEntry,
			{
				agentId: buddy.id,
				mode: 'background',
				milestones: { names: ['plan', 'ship'], mode: 'react' },
			},
		])
	})

	it('accepts a priced AI Gateway model on save and rejects an unpriced one', async () => {
		const fetchedAt = new Date()
		await db.insert(modelCatalog).values([
			{
				id: 'anthropic/test-priced',
				kind: 'chat',
				source: 'gateway',
				label: 'Test Priced',
				price: { input: 3_000_000, cachedInput: 300_000, output: 15_000_000 },
				functionCalling: true,
				fetchedAt,
			},
			{
				id: 'openai/test-unpriced',
				kind: 'chat',
				source: 'gateway',
				label: 'Test Unpriced',
				price: null,
				functionCalling: true,
				fetchedAt,
			},
		])

		const { principal, organizationId } = await seeded('gateway-save@example.com')
		const { id } = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ templateId: 'assistant', name: 'GW', modelId: 'anthropic/test-priced' },
			organizationId,
		)
		const current = await invoke(
			getAgentDefinitionOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		expect(current.definition.model.id).toBe('anthropic/test-priced')

		await expect(
			invoke(
				saveAgentVersionOp,
				{ db },
				principal,
				{
					agentId: id,
					definition: {
						...current.definition,
						model: { ...current.definition.model, id: 'openai/test-unpriced' },
					},
				},
				organizationId,
			),
		).rejects.toThrow('not offered')
	})

	it('allows creating and saving unpriced custom BYOK models when the org has an active matching key', async () => {
		const kek = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
		const { principal, organizationId } = await seeded('byok-custom@example.com')

		// Rejected when no matching BYOK key exists.
		await expect(
			invoke(
				createAgentOp,
				{ db },
				principal,
				{ templateId: 'assistant', name: 'NoKey', modelId: 'custom-myproxy/my-model' },
				organizationId,
			),
		).rejects.toThrow('not offered')

		// Add an active BYOK key for `myproxy`.
		await addOrgProviderKey(db, {
			organizationId,
			provider: 'myproxy',
			plaintext: 'sk-myproxy-secret',
			kek,
		})

		const { id } = await invoke(
			createAgentOp,
			{ db },
			principal,
			{ templateId: 'assistant', name: 'CustomBYOK', modelId: 'custom-myproxy/my-model' },
			organizationId,
		)
		const current = await invoke(
			getAgentDefinitionOp,
			{ db },
			principal,
			{ agentId: id },
			organizationId,
		)
		expect(current.definition.model.id).toBe('custom-myproxy/my-model')

		// Saving with custom primary and custom fallback succeeds.
		const validVoice = {
			...current.definition.voice,
			tts: { ...current.definition.voice.tts, model: '@cf/test/aura' as const, speaker: 'luna' },
			stt: { ...current.definition.voice.stt, model: '@cf/test/flux' as const },
		}
		await invoke(
			saveAgentVersionOp,
			{ db },
			principal,
			{
				agentId: id,
				definition: {
					...current.definition,
					model: {
						...current.definition.model,
						id: 'custom-myproxy/my-model-v2',
						fallbackId: 'myproxy/my-fallback',
					},
					voice: validVoice,
				},
			},
			organizationId,
		)

		// Revoking the key rejects saving a custom model again.
		await revokeOrgProviderKey(db, { organizationId, provider: 'myproxy' })
		await expect(
			invoke(
				saveAgentVersionOp,
				{ db },
				principal,
				{
					agentId: id,
					definition: {
						...current.definition,
						model: { ...current.definition.model, id: 'custom-myproxy/my-model-v3' },
						voice: validVoice,
					},
				},
				organizationId,
			),
		).rejects.toThrow('not offered')
	})

	it('runs voice on own-key and custom models, checking a listed model for its voices', async () => {
		const agent = await seeded('own-key-voice@example.com')
		const voice = (tts: { model: string; speaker: string }, stt: string) => ({
			...agent.def,
			voice: { ...agent.def.voice, tts, stt: { model: stt } },
		})
		const own = voice({ model: 'openai/tts-1', speaker: 'nova' }, 'openai/whisper-1')
		await expect(agent.save(own)).rejects.toThrow('needs an active OpenAI key')
		for (const provider of ['openai', 'groq'])
			await addOrgProviderKey(db, {
				organizationId: agent.organizationId,
				provider,
				plaintext: 'test-provider-key',
				kek: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
			})
		await agent.save(own)
		await expect(
			agent.save(voice({ model: 'openai/tts-1', speaker: 'asteria' }, 'openai/whisper-1')),
		).rejects.toThrow('tts-1 has no voice "asteria"')
		await agent.save(voice({ model: 'groq/playai-tts', speaker: 'Fritz-PlayAI' }, 'groq/whisper'))
		expect((await agent.readSettings()).definition.voice).toMatchObject({
			tts: { model: 'groq/playai-tts', speaker: 'Fritz-PlayAI' },
			stt: { model: 'groq/whisper' },
		})
	})

	describe('Gemini Live speech-to-text', () => {
		const kek = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
		const addKey = (organizationId: string, provider: string) =>
			addOrgProviderKey(db, { organizationId, provider, plaintext: 'test-provider-key', kek })

		async function geminiAgent(email: string) {
			const agent = await seeded(email)
			const def = {
				...agent.def,
				voice: { ...agent.def.voice, stt: { model: GEMINI_LIVE_STT_MODEL_ID } },
			}
			const option = async () =>
				(await agent.readSettings()).options.byok.stt.find((m) => m.id === GEMINI_LIVE_STT_MODEL_ID)
			const specRow = async () => {
				const { spec } = await invoke(
					getAgentSettingsSpecOp,
					{ db },
					agent.principal,
					{ agentId: agent.id },
					agent.organizationId,
				)
				const options = spec.elements['voice.stt.model']?.props.options as Array<{
					value: string
					label: string
					detail: string | null
				}>
				return options.find((o) => o.value === GEMINI_LIVE_STT_MODEL_ID)
			}
			return { ...agent, def, option, specRow }
		}

		it('is offered without a price and saves with an active Google key', async () => {
			const { organizationId, def, save, readSettings, option, specRow } =
				await geminiAgent('gemini-stt@example.com')
			await addKey(organizationId, 'google')
			expect(await option()).toEqual({
				id: GEMINI_LIVE_STT_MODEL_ID,
				label: 'gemini-transcribe-live-1',
				provider: 'google',
				hasKey: true,
				speakers: [],
			})
			expect(await specRow()).toEqual({
				value: GEMINI_LIVE_STT_MODEL_ID,
				label: 'gemini-transcribe-live-1',
				detail: "Runs on your organization's own Google key",
			})
			await save(def)
			expect((await readSettings()).definition.voice.stt.model).toBe(GEMINI_LIVE_STT_MODEL_ID)
		})

		it("is refused without a key, with another provider's key, or with another org's Google key", async () => {
			const { organizationId, def, save, option, specRow } = await geminiAgent(
				'gemini-stt-none@example.com',
			)
			const other = await owner('gemini-stt-other@example.com')
			await addKey(other.organizationId, 'google')
			const refused = async () => {
				expect(await option()).toMatchObject({ hasKey: false })
				expect(await specRow()).toMatchObject({
					detail: 'Needs an active Google key for this organization',
				})
				await expect(save(def)).rejects.toMatchObject({
					status: 'BAD_REQUEST',
					message: expect.stringContaining('needs an active Google key'),
				})
			}
			await refused()
			await addKey(organizationId, 'openai')
			await refused()
		})

		it('still loads an agent set to it after the key is revoked, and says why it is not offered', async () => {
			const { organizationId, def, save, option, readSettings, specRow } = await geminiAgent(
				'gemini-stt-revoked@example.com',
			)
			await addKey(organizationId, 'google')
			await save(def)
			await revokeOrgProviderKey(db, { organizationId, provider: 'google' })
			expect((await readSettings()).definition.voice.stt.model).toBe(GEMINI_LIVE_STT_MODEL_ID)
			expect(await option()).toMatchObject({ hasKey: false })
			expect(await specRow()).toEqual({
				value: GEMINI_LIVE_STT_MODEL_ID,
				label: 'gemini-transcribe-live-1',
				detail: 'Needs an active Google key for this organization',
			})
			await expect(save(def)).rejects.toThrow('needs an active Google key')
		})

		it('saves entirely custom STT, TTS, and speaker on a custom provider key and rejects invalid @cf/ models', async () => {
			const agent = await seeded('custom-voice@example.com')
			await addOrgProviderKey(db, {
				organizationId: agent.organizationId,
				provider: 'myproxy',
				plaintext: 'test-provider-key',
				baseUrl: 'https://voice.example.com/v1',
				kek,
			})
			await agent.save({
				...agent.def,
				voice: {
					...agent.def.voice,
					stt: { model: 'myproxy/faster-whisper' as typeof agent.def.voice.stt.model },
					tts: {
						model: 'myproxy/piper-tts' as typeof agent.def.voice.tts.model,
						speaker: 'custom-voice-1',
					},
				},
			})
			const saved = (await agent.readSettings()).definition.voice
			expect(saved.stt.model).toBe('myproxy/faster-whisper')
			expect(saved.tts.model).toBe('myproxy/piper-tts')
			expect(saved.tts.speaker).toBe('custom-voice-1')

			await expect(
				agent.save({
					...agent.def,
					voice: {
						...agent.def.voice,
						stt: { model: '@cf/deepgram/not-real' as typeof agent.def.voice.stt.model },
					},
				}),
			).rejects.toMatchObject({
				status: 'BAD_REQUEST',
				message: expect.stringContaining('not offered'),
			})
		})
	})

	it('throws OperationError NOT_FOUND instead of ZodError when activeVersionId is null', async () => {
		const o = await owner('missing-version@example.com')
		const agentId = 'agent_missing_version'
		await db.insert(agents).values({
			id: agentId,
			organizationId: o.organizationId,
			name: 'Orphan',
			templateId: 'assistant',
			activeVersionId: null,
			createdBy: o.user.id,
		})
		await expect(
			invoke(getAgentSettingsOp, { db }, o.principal, { agentId }, o.organizationId),
		).rejects.toThrow('no active definition version')
	})
})
