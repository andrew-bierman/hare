import { capabilitiesOf, parseDefinition } from '@hare/definition'
import { parseCatalog } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import fixture from '../../kit/test/fixtures/workers-ai-models.json'
import {
	assistantTemplate,
	getTemplate,
	LockedOverrideError,
	liveCapabilities,
	notesTemplate,
	offeredTemplates,
	plannerTemplate,
	resolve,
	SETUP_STEPS,
	supportTemplate,
	TEMPLATES,
	type Template,
	webResearcherTemplate,
} from '../src'

type FixtureEntry = { task?: { name?: string } }
const chatModels = parseCatalog(
	(fixture as FixtureEntry[]).filter((entry) => entry.task?.name === 'Text Generation'),
)
const offeredChatIds = new Set(
	chatModels
		.filter((m) => m.price !== null && m.functionCalling && !m.deprecationDate)
		.map((m) => m.id),
)

describe('template registry', () => {
	it('has unique template ids', () => {
		const ids = TEMPLATES.map((t) => t.id)
		expect(new Set(ids).size).toBe(ids.length)
		expect(getTemplate('assistant')).toBe(assistantTemplate)
		expect(getTemplate('web-researcher')).toBe(webResearcherTemplate)
		expect(getTemplate('notes')).toBe(notesTemplate)
		expect(getTemplate('planner')).toBe(plannerTemplate)
		expect(getTemplate('support')).toBe(supportTemplate)
		expect(getTemplate('does-not-exist')).toBeUndefined()
	})

	describe.each(TEMPLATES)('$id', (template) => {
		// Test 1: resolves with no overrides and round-trips through JSON.
		it('resolves to a valid AgentDefinitionV1 with no overrides and round-trips', () => {
			const def = resolve(template)
			expect(parseDefinition(JSON.parse(JSON.stringify(def)))).toEqual(def)
		})

		// Test 2: locked paths reject overrides; unlocked overrides parse.
		it('enforces locked paths and accepts unlocked overrides', () => {
			const def = resolve(template)
			const overridden = resolve(template, { name: 'Custom name' })
			expect(overridden.name).toBe('Custom name')

			for (const pointer of template.locked) {
				const parts = pointer.slice(1).split('/')
				let current: unknown = def
				for (const part of parts) {
					current = (current as Record<string, unknown>)[part]
				}
				const different =
					typeof current === 'boolean'
						? !current
						: typeof current === 'number'
							? current + 1
							: `${String(current)}-changed`
				const patch: Record<string, unknown> = {}
				let cursor = patch
				for (let i = 0; i < parts.length - 1; i++) {
					const part = parts[i]
					if (!part) continue
					const next: Record<string, unknown> = {}
					cursor[part] = next
					cursor = next
				}
				const last = parts.at(-1)
				if (last) cursor[last] = different
				expect(() => resolve(template, patch)).toThrow(LockedOverrideError)
			}
		})

		// Test 3: requires equals the capabilities the resolved definition uses.
		it('declares requires equal to the capabilities its definition uses', () => {
			const def = resolve(template)
			expect([...capabilitiesOf(def)].sort()).toEqual([...template.requires].sort())
		})

		// Test 4: default model is in offered chat models from the catalog fixture.
		it('uses a default model offered by the catalog fixture', () => {
			const def = resolve(template)
			expect(offeredChatIds.has(def.model.id)).toBe(true)
			expect(offeredChatIds.has(def.model.fallbackId)).toBe(true)
		})

		// Test 5: starters are non-empty and setup steps name known step ids.
		it('has non-empty starters and known setup steps', () => {
			expect(template.starters.length).toBeGreaterThan(0)
			expect(template.starters.every((s) => s.trim().length > 0)).toBe(true)
			const known = new Set<string>(SETUP_STEPS)
			for (const step of template.setup) {
				expect(known.has(step)).toBe(true)
			}
		})
	})

	it('rejects an override on a locked path via resolve()', () => {
		const locked: Template = {
			...assistantTemplate,
			id: 'voice-assistant-test',
			requires: ['chat', 'voice', 'reminders'],
			definition: { ...assistantTemplate.definition, voice: { enabled: true } },
			locked: ['/voice/enabled'],
		}
		expect(() => resolve(locked, { voice: { enabled: false } })).toThrow(LockedOverrideError)
		expect(
			resolve(locked, { voice: { enabled: true, plainSpeech: false } }).voice.plainSpeech,
		).toBe(false)
	})

	it('filters out templates with non-live capabilities', () => {
		expect(offeredTemplates()).toContain(assistantTemplate)
		expect(offeredTemplates()).toContain(webResearcherTemplate)
		expect(offeredTemplates()).toContain(notesTemplate)
		expect(offeredTemplates()).toContain(plannerTemplate)
		expect(offeredTemplates()).toContain(supportTemplate)

		const noWeb = offeredTemplates(liveCapabilities({ web: false }))
		expect(noWeb).not.toContain(assistantTemplate)
		expect(noWeb).not.toContain(webResearcherTemplate)
		expect(noWeb).not.toContain(supportTemplate)
		expect(noWeb).toContain(notesTemplate)
		expect(noWeb).toContain(plannerTemplate)

		const noReminders = offeredTemplates(liveCapabilities({ reminders: false }))
		expect(noReminders).not.toContain(assistantTemplate)
		expect(noReminders).not.toContain(plannerTemplate)
		expect(noReminders).toContain(webResearcherTemplate)
		expect(noReminders).toContain(notesTemplate)
		expect(noReminders).toContain(supportTemplate)

		const noWorkspace = offeredTemplates(liveCapabilities({ workspace: false }))
		expect(noWorkspace).not.toContain(notesTemplate)
		expect(noWorkspace).toContain(assistantTemplate)
	})

	it('matches the M1 batch 1 template specs', () => {
		const researcher = resolve(webResearcherTemplate)
		expect(researcher.tools.webSearch).toBe(true)
		expect(researcher.tools.webFetch).toBe(true)
		expect(researcher.tools.reminders).toBe(false)
		expect(researcher.loop.maxSteps).toBe(15)
		expect(researcher.tools.maxResultChars).toBe(12_000)

		const notes = resolve(notesTemplate)
		expect(notes.tools.workspace).toBe(true)
		expect(notes.tools.webSearch).toBe(false)
		expect(notes.tools.webFetch).toBe(false)
		expect(notes.tools.reminders).toBe(false)

		const planner = resolve(plannerTemplate)
		expect(planner.tools.reminders).toBe(true)
		expect(planner.tools.webSearch).toBe(false)
		expect(planner.tools.webFetch).toBe(false)
		expect(planner.blocks).toMatchObject([
			{ label: 'tasks', maxTokens: 2_000, writable: true, initial: '' },
		])

		const support = resolve(supportTemplate)
		expect(support.memory.enabled).toBe(false)
		expect(support.tools.webFetch).toBe(true)
		expect(support.tools.webSearch).toBe(false)
		expect(support.tools.reminders).toBe(false)
		expect(support.blocks).toMatchObject([
			{ label: 'product', maxTokens: 8_000, writable: false, initial: '' },
		])
		expect(supportTemplate.setup).toEqual(['fill-block:product'])
	})
})
