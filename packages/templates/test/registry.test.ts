import { capabilitiesOf, parseDefinition } from '@hare/definition'
import { parseCatalog } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import fixture from '../../kit/test/fixtures/workers-ai-models.json'
import {
	assistantTemplate,
	getTemplate,
	LockedOverrideError,
	liveCapabilities,
	offeredTemplates,
	resolve,
	SETUP_STEPS,
	TEMPLATES,
	type Template,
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
		expect(offeredTemplates(liveCapabilities({ web: false }))).not.toContain(assistantTemplate)
		expect(offeredTemplates(liveCapabilities({ reminders: false }))).not.toContain(
			assistantTemplate,
		)
	})
})
