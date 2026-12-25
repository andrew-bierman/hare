import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createAgentOp,
	exportAgentOp,
	importAgentOp,
	invoke,
	listAgentsOp,
	OperationError,
	previewImportOp,
	saveAgentVersionOp,
	type Principal,
} from '@hare/core'
import { addOrgProviderKey, createDb } from '@hare/data'
import { agents, modelCatalog } from '@hare/data/schema'
import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit/browser'
import { beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const CHAT_MODEL = '@cf/test/export-chat'
const TTS_MODEL = '@cf/test/export-tts'
const STT_MODEL = '@cf/test/export-stt'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const fetchedAt = new Date()
	const price = { input: 100_000, output: 300_000 }
	await db.insert(modelCatalog).values([
		{
			id: CHAT_MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Export Chat',
			price,
			contextWindow: 128_000,
			functionCalling: true,
			fetchedAt,
		},
		{
			id: TTS_MODEL,
			kind: 'tts',
			source: 'workers-ai',
			label: 'Export TTS',
			price: { 'per 1k characters': 15_000 },
			voices: ['asteria'],
			fetchedAt,
		},
		{
			id: STT_MODEL,
			kind: 'stt',
			source: 'workers-ai',
			label: 'Export STT',
			price: { 'per audio minute': 7_700 },
			fetchedAt,
		},
	])
})

async function owner(email: string) {
	const signed = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: signed.headers })
	const principal: Principal = {
		user: {
			id: signed.user.id,
			name: signed.user.name,
			email: signed.user.email,
			image: signed.user.image ?? null,
		},
		isPlatformAdmin: async () => false,
	}
	return { ...signed, organizationId, principal }
}

async function createAgent(organizationId: string, principal: Principal, name: string) {
	return invoke(
		createAgentOp,
		{ db },
		principal,
		{ templateId: 'assistant', name, modelId: CHAT_MODEL },
		organizationId,
	)
}

describe('agent export/import', () => {
	it('round-trips an exported definition into a new agent in the same org', async () => {
		const { organizationId, principal } = await owner('export-roundtrip@example.com')
		const { id } = await createAgent(organizationId, principal, 'Original')
		const exported = await invoke(exportAgentOp, { db }, principal, { agentId: id }, organizationId)
		expect(exported.format).toBe('hare.agent-export')
		expect(exported.version).toBe(1)
		expect(exported.definition).toMatchObject({ name: 'Original' })
		expect(exported.preview.model.id).toBe(CHAT_MODEL)
		expect(exported.preview.tools).toContain('web-search')
		expect(exported.preview.mcpServers).toEqual([])

		const preview = await invoke(
			previewImportOp,
			{ db },
			principal,
			{ definition: exported },
			organizationId,
		)
		// The created agent uses CHAT_MODEL as its primary model, so only the fallback
		// (a template default not in this test's catalog) is swapped.
		expect(preview.notices).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: 'model-swapped', field: 'model.fallbackId' }),
			]),
		)
		expect(preview.preview.model.id).toBe(CHAT_MODEL)

		const imported = await invoke(
			importAgentOp,
			{ db },
			principal,
			{ definition: exported },
			organizationId,
		)
		expect(imported.id).not.toBe(id)
		expect(imported.definition).toMatchObject({ name: 'Original' })
		const listed = await invoke(listAgentsOp, { db }, principal, undefined, organizationId)
		expect(listed.agents.map((a) => a.id)).toContain(imported.id)
		expect(listed.agents.map((a) => a.id)).toContain(id)
	})

	it('rejects malformed files and non-definitions', async () => {
		const { organizationId, principal } = await owner('export-malformed@example.com')
		await expect(
			invoke(
				previewImportOp,
				{ db },
				principal,
				{
					definition: {
						format: 'hare.agent-export',
						version: 1,
						exportedAt: 'x',
						definition: { name: 'x' },
					},
				},
				organizationId,
			),
		).rejects.toThrow('Exported definition is invalid')
		await expect(
			invoke(
				previewImportOp,
				{ db },
				principal,
				{ definition: { name: 'no model' } },
				organizationId,
			),
		).rejects.toThrow('model')
		await expect(
			invoke(previewImportOp, { db }, principal, { definition: 'not an object' }, organizationId),
		).rejects.toThrow('definition')
	})

	it('swaps models not in the live catalog for the catalog default', async () => {
		const { organizationId, principal } = await owner('export-swap@example.com')
		const definition = {
			name: 'Swapped',
			model: { id: '@cf/unknown/chat', fallbackId: '@cf/unknown/fallback' },
			instructions: 'Be helpful.',
			voice: {
				tts: { model: '@cf/unknown/tts', speaker: 'asteria' },
				stt: { model: '@cf/unknown/stt' },
			},
		}
		const preview = await invoke(previewImportOp, { db }, principal, { definition }, organizationId)
		expect(preview.preview.model.id).toBe(CHAT_MODEL)
		expect(preview.preview.model.fallbackId).toBe(CHAT_MODEL)
		expect(preview.preview.voice.ttsModel).toBe(TTS_MODEL)
		expect(preview.preview.voice.sttModel).toBe(STT_MODEL)
		expect(preview.notices).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'model-swapped',
					field: 'model.id',
					from: '@cf/unknown/chat',
				}),
				expect.objectContaining({ kind: 'model-swapped', field: 'voice.tts.model' }),
			]),
		)
	})

	it('rejects MCP URLs that are not public https hosts', async () => {
		const { organizationId, principal } = await owner('export-mcp@example.com')
		const definition = {
			name: 'Bad MCP',
			model: { id: CHAT_MODEL },
			instructions: 'Be helpful.',
			mcp: { servers: [{ name: 'bad', url: 'https://10.0.0.1/mcp' }] },
		}
		await expect(
			invoke(
				previewImportOp,
				{ db, hareHosts: ['hare.example.com'] },
				principal,
				{ definition },
				organizationId,
			),
		).rejects.toThrow('bad')
	})

	it('imports into another org without touching the source org', async () => {
		const source = await owner('export-source@example.com')
		const target = await owner('export-target@example.com')
		const { id } = await createAgent(source.organizationId, source.principal, 'Source Agent')
		const exported = await invoke(
			exportAgentOp,
			{ db },
			source.principal,
			{ agentId: id },
			source.organizationId,
		)
		const imported = await invoke(
			importAgentOp,
			{ db },
			target.principal,
			{ definition: exported },
			target.organizationId,
		)
		expect(imported.id).not.toBe(id)
		const sourceList = await invoke(
			listAgentsOp,
			{ db },
			source.principal,
			undefined,
			source.organizationId,
		)
		expect(sourceList.agents.map((a) => a.id)).not.toContain(imported.id)
		const targetList = await invoke(
			listAgentsOp,
			{ db },
			target.principal,
			undefined,
			target.organizationId,
		)
		expect(targetList.agents.map((a) => a.id)).toContain(imported.id)
		// The imported agent is a fresh row in the target org, not a new version of the source.
		const [row] = await db.select().from(agents).where(eq(agents.id, imported.id))
		expect(row?.organizationId).toBe(target.organizationId)
		expect(row?.templateId).toBe('imported')
	})

	it('accepts valid sampling and rejects out-of-range sampling and cloudflare providerOptions with the same messages as save', async () => {
		const { organizationId, principal } = await owner('export-sampling@example.com')
		const { id: agentId } = await createAgent(organizationId, principal, 'Save Baseline')

		const valid = {
			name: 'Valid Sampling',
			model: {
				id: CHAT_MODEL,
				fallbackId: CHAT_MODEL,
				sampling: { temperature: 0.7, maxOutputTokens: 2048 },
			},
			instructions: 'Be helpful.',
			voice: {
				tts: { model: TTS_MODEL, speaker: 'asteria' },
				stt: { model: STT_MODEL },
			},
		}
		const imported = await invoke(
			importAgentOp,
			{ db },
			principal,
			{ definition: valid },
			organizationId,
		)
		expect(imported.definition).toMatchObject({
			name: 'Valid Sampling',
			model: { sampling: { temperature: 0.7, maxOutputTokens: 2048 } },
		})

		const invalidCases = [
			{
				name: 'Exceeds context window',
				sampling: { maxOutputTokens: 200_000 },
			},
			{
				name: 'Unsupported topK',
				sampling: { topK: 40 },
			},
			{
				name: 'Out of schema range temperature',
				sampling: { temperature: 3 },
			},
			{
				name: 'Spoofed cloudflare providerOptions',
				providerOptions: { cloudflare: { metadata: { org: 'spoof' } } },
			},
		]

		for (const bad of invalidCases) {
			const definition = {
				name: bad.name,
				model: {
					id: CHAT_MODEL,
					fallbackId: CHAT_MODEL,
					...(bad.sampling ? { sampling: bad.sampling } : {}),
					...(bad.providerOptions ? { providerOptions: bad.providerOptions } : {}),
				},
				instructions: 'Be helpful.',
				voice: {
					tts: { model: TTS_MODEL, speaker: 'asteria' },
					stt: { model: STT_MODEL },
				},
			}

			let saveError: unknown
			try {
				await invoke(saveAgentVersionOp, { db }, principal, { agentId, definition }, organizationId)
			} catch (err) {
				saveError = err
			}
			expect(saveError).toBeInstanceOf(OperationError)

			let importError: unknown
			try {
				await invoke(importAgentOp, { db }, principal, { definition }, organizationId)
			} catch (err) {
				importError = err
			}
			expect(importError).toBeInstanceOf(OperationError)
			expect((importError as OperationError).status).toBe((saveError as OperationError).status)
			expect((importError as OperationError).message).toBe((saveError as OperationError).message)
		}
	})

	it('imports only what can be saved again: resets the speaker and effort, refuses a broken schema', async () => {
		const { organizationId, principal } = await owner('export-savable@example.com')
		const base = {
			name: 'Savable',
			model: { id: CHAT_MODEL, fallbackId: CHAT_MODEL, reasoningEffort: 'high' },
			instructions: 'Be helpful.',
			voice: { tts: { model: TTS_MODEL, speaker: 'nobody' }, stt: { model: STT_MODEL } },
		}
		const run = (definition: unknown) =>
			invoke(importAgentOp, { db }, principal, { definition }, organizationId)
		const imported = await run(base)
		expect(imported.definition).toMatchObject({
			model: { reasoningEffort: 'provider-default' },
			voice: { tts: { speaker: 'asteria' } },
		})
		await expect(
			invoke(
				saveAgentVersionOp,
				{ db },
				principal,
				{ agentId: imported.id, definition: imported.definition },
				organizationId,
			),
		).resolves.toMatchObject({ versionNumber: 2 })

		await expect(
			run({
				...base,
				responseSchema: { type: 'object', properties: { a: { $ref: '#/$defs/none' } } },
			}),
		).rejects.toMatchObject({
			status: 'BAD_REQUEST',
			message: expect.stringContaining('Unresolved local $ref'),
		})
	})

	it('answers NOT_FOUND for an agent with no active version', async () => {
		const { organizationId, principal } = await owner('export-no-version@example.com')
		const { id } = await createAgent(organizationId, principal, 'No Version')
		await db.update(agents).set({ activeVersionId: null }).where(eq(agents.id, id))
		await expect(
			invoke(exportAgentOp, { db }, principal, { agentId: id }, organizationId),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
	})

	it('preserves and imports custom BYOK models when the target org has an active matching key', async () => {
		const kek = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
		const { organizationId, principal } = await owner('export-byok-custom@example.com')
		const definition = {
			name: 'BYOK Import',
			model: {
				id: 'custom-myproxy/custom-chat',
				fallbackId: 'custom-myproxy/custom-fallback',
			},
			instructions: 'Be helpful.',
			voice: {
				tts: { model: TTS_MODEL, speaker: 'asteria' },
				stt: { model: STT_MODEL },
			},
		}

		// Without a key, previewImport swaps the unknown model to the catalog default.
		const swappedPreview = await invoke(
			previewImportOp,
			{ db },
			principal,
			{ definition },
			organizationId,
		)
		expect(swappedPreview.definition.model.id).toBe(CHAT_MODEL)
		expect(swappedPreview.notices.some((n) => n.kind === 'model-swapped')).toBe(true)

		// With an active key, preview and import keep the custom BYOK models without swapping.
		await addOrgProviderKey(db, {
			organizationId,
			provider: 'myproxy',
			plaintext: 'sk-myproxy-import',
			kek,
		})
		const byokPreview = await invoke(
			previewImportOp,
			{ db },
			principal,
			{ definition },
			organizationId,
		)
		expect(byokPreview.definition.model.id).toBe('custom-myproxy/custom-chat')
		expect(byokPreview.definition.model.fallbackId).toBe('custom-myproxy/custom-fallback')
		expect(byokPreview.notices.some((n) => n.kind === 'model-swapped')).toBe(false)

		const imported = await invoke(importAgentOp, { db }, principal, { definition }, organizationId)
		expect(imported.definition.model.id).toBe('custom-myproxy/custom-chat')
	})

	it('keeps Gemini Live speech-to-text only when the target org has an active Google key', async () => {
		const { organizationId, principal } = await owner('export-gemini-stt@example.com')
		const definition = {
			name: 'Gemini Import',
			model: { id: CHAT_MODEL, fallbackId: CHAT_MODEL },
			instructions: 'Be helpful.',
			voice: {
				tts: { model: TTS_MODEL, speaker: 'asteria' },
				stt: { model: GEMINI_LIVE_STT_MODEL_ID },
			},
		}
		const preview = () => invoke(previewImportOp, { db }, principal, { definition }, organizationId)

		const swapped = await preview()
		expect(swapped.preview.voice.sttModel).toBe(STT_MODEL)
		expect(swapped.notices).toEqual([
			{
				kind: 'model-swapped',
				field: 'voice.stt.model',
				from: GEMINI_LIVE_STT_MODEL_ID,
				to: STT_MODEL,
			},
		])

		await addOrgProviderKey(db, {
			organizationId,
			provider: 'google',
			plaintext: 'test-provider-key',
			kek: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
		})
		const kept = await preview()
		expect(kept.preview.voice.sttModel).toBe(GEMINI_LIVE_STT_MODEL_ID)
		expect(kept.notices).toEqual([])

		definition.voice.tts = { model: 'google/gemini-3.8-flash-tts', speaker: 'asteria' }
		const ownVoice = await preview()
		expect(ownVoice.preview.voice).toMatchObject({
			ttsModel: 'google/gemini-3.8-flash-tts',
			speaker: 'Kore',
		})
	})
})
