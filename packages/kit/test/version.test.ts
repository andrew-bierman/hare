import { describe, expect, it } from 'vitest'
import { baseSettingsResponse } from '../src/settings-response'
import { versionLabel, versionStatus } from '../src/version'

const older = { id: 'aaaaaaaa-1111', tag: '', timestamp: '2026-12-20T10:00:00.000Z' }
const newer = { id: 'bbbbbbbb-2222', tag: '', timestamp: '2026-12-20T11:00:00.000Z' }

describe('what the app makes of the running builds', () => {
	it('raises nothing while the page, the Worker and the agent run one build', () => {
		expect(versionStatus(newer, newer, newer)).toEqual({ reload: false, agentUpdating: false })
	})

	it('offers a reload once the Worker serves another build than the page loaded with', () => {
		expect(versionStatus(older, newer, newer).reload).toBe(true)
	})

	it("shows the agent updating while it still runs a build older than the page's", () => {
		expect(versionStatus(newer, newer, older)).toEqual({ reload: false, agentUpdating: true })
	})

	it('counts an agent that reports no build as older than the page', () => {
		expect(versionStatus(newer, newer, null).agentUpdating).toBe(true)
	})

	it('does not show the agent updating when it is ahead of a stale page', () => {
		expect(versionStatus(older, newer, newer)).toEqual({ reload: true, agentUpdating: false })
	})

	it('raises nothing while a build is unknown, as in local development', () => {
		expect(versionStatus(null, newer, older)).toEqual({ reload: false, agentUpdating: false })
		expect(versionStatus(newer, undefined, undefined)).toEqual({
			reload: false,
			agentUpdating: false,
		})
	})

	it('labels a build by its short id and deploy time', () => {
		expect(versionLabel(newer, 'en-US')).toMatch(/^bbbbbbbb · Dec 20, 2026/)
	})
})

describe('settings responses across version skew', () => {
	const current = {
		models: [
			{
				id: '@cf/openai/gpt-oss-120b',
				label: 'gpt-oss-120b',
				price: { input: 0.35, cachedInput: 0.35, output: 0.75 },
				contextWindow: 128_000,
				deprecationDate: null,
				efforts: ['low', 'medium', 'high'],
				effort: 'low',
			},
		],
		catalog: { source: 'live', fetchedAt: 1, lastError: null, lastAttemptAt: 1 },
		ttsModels: [{ id: '@cf/deepgram/aura-1', label: 'aura-1', price: null, speakers: ['luna'] }],
		sttModels: [{ id: '@cf/deepgram/flux', label: 'flux', price: null }],
		version: newer,
	}

	it("parses a current agent's response as sent", () => {
		expect(baseSettingsResponse.parse(current)).toEqual(current)
	})

	it("reads an agent older than a field with the field's default", () => {
		const { version: _version, models, ...rest } = current
		const previous = { ...rest, models: models.map(({ efforts: _e, effort: _f, ...m }) => m) }
		const parsed = baseSettingsResponse.parse(previous)
		expect(parsed.version).toBeNull()
		expect(parsed.models[0]).toMatchObject({ efforts: [], effort: null })
	})

	it('rejects an effort outside the known set', () => {
		const bad = { ...current, models: [{ ...current.models[0], effort: 'extreme' }] }
		expect(baseSettingsResponse.safeParse(bad).success).toBe(false)
	})
})
