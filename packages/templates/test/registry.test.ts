import { capabilitiesOf, mcpUrlProblem, parseDefinition } from '@hare/definition'
import { parseCatalog } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import fixture from '../../kit/test/fixtures/workers-ai-models.json'
import {
	agentTemplates,
	approvalReportTemplate,
	assistantTemplate,
	browserAgentTemplate,
	coderTemplate,
	geminiDocsTemplate,
	getTemplate,
	hareGuideTemplate,
	integrationTemplates,
	LockedOverrideError,
	liveCapabilities,
	mcpConnectorTemplate,
	notesTemplate,
	offeredTemplates,
	plannerTemplate,
	resolve,
	SETUP_STEPS,
	supportTemplate,
	TEMPLATES,
	type Template,
	templateKindOf,
	validateTemplateRegistry,
	voiceAssistantTemplate,
	webResearcherTemplate,
	workerTemplate,
	workerTemplates,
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
		expect(getTemplate('hare-guide')).toBe(hareGuideTemplate)
		expect(getTemplate('mcp-connector')).toBe(mcpConnectorTemplate)
		expect(getTemplate('gemini-docs')).toBe(geminiDocsTemplate)
		expect(getTemplate('voice-assistant')).toBe(voiceAssistantTemplate)
		expect(getTemplate('coder')).toBe(coderTemplate)
		expect(getTemplate('browser-agent')).toBe(browserAgentTemplate)
		expect(getTemplate('approval-report')).toBe(approvalReportTemplate)
		expect(getTemplate('worker')).toBe(workerTemplate)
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

		// Test 3: requires equals the capabilities the resolved definition uses (plus setup-time MCP client).
		it('declares requires equal to the capabilities its definition uses', () => {
			const def = resolve(template)
			const used = capabilitiesOf(def)
			if (template.setup.includes('add-mcp-server')) used.add('mcp-client')
			// Voice is on by default but optional: only a template that locks it on requires it.
			if (!template.locked.includes('/voice/enabled')) used.delete('voice')
			expect([...used].sort()).toEqual([...template.requires].sort())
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

	it('filters out templates with non-live capabilities and defaults to agent kind', () => {
		expect(offeredTemplates()).toContain(assistantTemplate)
		expect(offeredTemplates()).toContain(webResearcherTemplate)
		expect(offeredTemplates()).toContain(notesTemplate)
		expect(offeredTemplates()).toContain(plannerTemplate)
		expect(offeredTemplates()).toContain(supportTemplate)
		expect(offeredTemplates()).toContain(hareGuideTemplate)
		expect(offeredTemplates()).toContain(voiceAssistantTemplate)
		expect(offeredTemplates()).not.toContain(mcpConnectorTemplate)
		expect(offeredTemplates()).not.toContain(geminiDocsTemplate)
		expect(offeredTemplates()).not.toContain(workerTemplate)

		expect(agentTemplates()).toEqual(offeredTemplates())
		expect(integrationTemplates()).toEqual([mcpConnectorTemplate, geminiDocsTemplate])
		expect(workerTemplates()).toEqual([workerTemplate])
		expect(offeredTemplates(liveCapabilities(), { kind: 'all' })).toContain(mcpConnectorTemplate)
		expect(offeredTemplates(liveCapabilities(), { kind: 'all' })).toContain(geminiDocsTemplate)
		expect(offeredTemplates(liveCapabilities(), { kind: 'all' })).toContain(workerTemplate)

		const noWeb = offeredTemplates(liveCapabilities({ web: false }))
		expect(noWeb).not.toContain(assistantTemplate)
		expect(noWeb).not.toContain(webResearcherTemplate)
		expect(noWeb).not.toContain(supportTemplate)
		expect(noWeb).toContain(notesTemplate)
		expect(noWeb).toContain(plannerTemplate)
		expect(noWeb).toContain(voiceAssistantTemplate)

		const noReminders = offeredTemplates(liveCapabilities({ reminders: false }))
		expect(noReminders).not.toContain(assistantTemplate)
		expect(noReminders).not.toContain(plannerTemplate)
		expect(noReminders).not.toContain(voiceAssistantTemplate)
		expect(noReminders).toContain(webResearcherTemplate)
		expect(noReminders).toContain(notesTemplate)
		expect(noReminders).toContain(supportTemplate)

		const noWorkspace = offeredTemplates(liveCapabilities({ workspace: false }))
		expect(noWorkspace).not.toContain(notesTemplate)
		expect(noWorkspace).toContain(assistantTemplate)
		expect(workerTemplates(liveCapabilities({ workspace: false }))).toEqual([])

		const noMcp = offeredTemplates(liveCapabilities({ 'mcp-client': false }), { kind: 'all' })
		expect(noMcp).not.toContain(mcpConnectorTemplate)
		expect(noMcp).not.toContain(geminiDocsTemplate)
		expect(noMcp).toContain(assistantTemplate)

		const noVoice = offeredTemplates(liveCapabilities({ voice: false }))
		expect(noVoice).not.toContain(voiceAssistantTemplate)
		expect(noVoice).toContain(assistantTemplate)
	})

	it('defines worker template with least-privilege tools and validates registry invariants', () => {
		expect(templateKindOf(assistantTemplate)).toBe('agent')
		expect(templateKindOf(mcpConnectorTemplate)).toBe('integration')
		expect(templateKindOf(geminiDocsTemplate)).toBe('integration')
		expect(templateKindOf(workerTemplate)).toBe('worker')

		const worker = resolve(workerTemplate)
		expect(worker.memory.enabled).toBe(false)
		expect(worker.tools.workspace).toBe(true)
		expect(worker.tools.toolSearch).toBe(true)
		expect(worker.tools.webSearch).toBe(false)
		expect(worker.tools.webFetch).toBe(false)
		expect(worker.tools.reminders).toBe(false)
		expect(worker.tools.historySearch).toBe(false)
		expect(worker.loop.maxSteps).toBe(15)
		expect(workerTemplate.defaultMaxConcurrent).toBe(3)
		expect(workerTemplate.toolsAllowlist).toEqual(['workspace', 'toolSearch'])

		expect(validateTemplateRegistry()).toEqual({ errors: [], warnings: [] })

		const dupResult = validateTemplateRegistry([
			assistantTemplate,
			{ ...assistantTemplate, title: 'assistant' },
			{ ...workerTemplate, id: 'long-desc', title: 'Long Desc', description: 'a'.repeat(201) },
		])
		expect(dupResult.errors).toEqual([
			'Duplicate template id: assistant',
			'Duplicate template title: assistant',
		])
		expect(dupResult.warnings).toHaveLength(1)
	})

	it('ships hare-guide as a first-party agent template backed by Hare /mcp', () => {
		expect(templateKindOf(hareGuideTemplate)).toBe('agent')
		expect(hareGuideTemplate.mcpServers).toEqual(['hare'])
		expect(hareGuideTemplate.setup).toEqual(['add-mcp-server'])
		expect(hareGuideTemplate.definition.instructions).toContain('getAgentSettingsSpec')
		expect(hareGuideTemplate.definition.instructions).toContain('getAgentDefinition')
		expect(hareGuideTemplate.definition.instructions).toContain('confirmation')
		const resolved = resolve(hareGuideTemplate)
		expect(resolved.tools.toolSearch).toBe(true)
		expect(resolved.tools.webSearch).toBe(false)
		expect(resolved.mcp.servers).toEqual([])
	})

	it('matches the M1 batch 1 template specs', () => {
		const researcher = resolve(webResearcherTemplate)
		expect(researcher.tools.webSearch).toBe(true)
		expect(researcher.tools.webFetch).toBe(true)
		expect(researcher.tools.reminders).toBe(false)
		expect(researcher.loop.maxSteps).toBe(25)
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

	it('matches the M1 batch 2 template specs', () => {
		const mcpConnector = resolve(mcpConnectorTemplate)
		expect(mcpConnector.tools.toolSearch).toBe(true)
		expect(mcpConnector.tools.webSearch).toBe(false)
		expect(mcpConnector.tools.webFetch).toBe(false)
		expect(mcpConnector.tools.reminders).toBe(false)
		expect(mcpConnector.mcp.servers).toEqual([])
		expect(mcpConnectorTemplate.setup).toEqual(['add-mcp-server'])

		const voiceAssistant = resolve(voiceAssistantTemplate)
		expect(voiceAssistant.voice.enabled).toBe(true)
		expect(voiceAssistant.voice.plainSpeech).toBe(true)
		expect(voiceAssistant.tools.reminders).toBe(true)
		expect(voiceAssistant.tools.webSearch).toBe(false)
		expect(voiceAssistant.tools.webFetch).toBe(false)
		expect(voiceAssistantTemplate.locked).toEqual(['/voice/enabled'])
		expect(voiceAssistantTemplate.setup).toEqual(['enable-voice'])
		expect(() => resolve(voiceAssistantTemplate, { voice: { enabled: false } })).toThrow(
			LockedOverrideError,
		)
	})

	it('ships coder with sandboxed code and files that ask first', () => {
		expect(templateKindOf(coderTemplate)).toBe('agent')
		const coder = resolve(coderTemplate)
		expect(coder.tools).toMatchObject({
			codeExecution: true,
			workspace: true,
			browser: false,
			webSearch: false,
			webFetch: false,
			reminders: false,
			approval: { codeExecution: 'ask', workspace: 'ask' },
		})

		expect(offeredTemplates()).toContain(coderTemplate)
		const noCode = offeredTemplates(liveCapabilities({ code: false }))
		expect(noCode).not.toContain(coderTemplate)
		expect(noCode).toContain(notesTemplate)
		expect(offeredTemplates(liveCapabilities({ workspace: false }))).not.toContain(coderTemplate)
	})

	it('ships browser-agent with the browser, told to read pages without screenshots', () => {
		expect(templateKindOf(browserAgentTemplate)).toBe('agent')
		const browserAgent = resolve(browserAgentTemplate)
		expect(browserAgent.tools).toMatchObject({
			browser: true,
			codeExecution: false,
			workspace: false,
			webSearch: false,
			webFetch: false,
			reminders: false,
			approval: { browser: 'ask' },
		})
		expect(browserAgent.instructions).toContain('Runtime.evaluate')
		expect(browserAgent.instructions).toContain('Screenshots are not available')

		expect(offeredTemplates()).toContain(browserAgentTemplate)
		const noBrowser = offeredTemplates(liveCapabilities({ browser: false }))
		expect(noBrowser).not.toContain(browserAgentTemplate)
		expect(noBrowser).toContain(webResearcherTemplate)
	})

	it('ships approval-report with a workflow that publishes only after approval', () => {
		expect(templateKindOf(approvalReportTemplate)).toBe('agent')
		const report = resolve(approvalReportTemplate)
		expect(report.tools).toMatchObject({
			codeExecution: false,
			browser: false,
			workspace: false,
			webSearch: false,
			webFetch: false,
			reminders: false,
		})
		expect(report.workflows).toHaveLength(1)
		expect(report.workflows[0]).toMatchObject({
			name: 'report',
			triggers: { webhook: false },
			steps: [
				{
					id: 'draft',
					type: 'agent',
					needs: [],
					prompt: expect.stringContaining('{{input}}'),
				},
				{
					id: 'approve',
					type: 'approval',
					needs: ['draft'],
					message: expect.stringContaining('{{steps.draft.text}}'),
				},
				{
					id: 'publish',
					type: 'agent',
					needs: ['approve'],
					prompt: expect.stringContaining('{{steps.draft.text}}'),
				},
			],
		})

		expect(offeredTemplates()).toContain(approvalReportTemplate)
		const noWorkflows = offeredTemplates(liveCapabilities({ workflows: false }))
		expect(noWorkflows).not.toContain(approvalReportTemplate)
		expect(noWorkflows).toContain(plannerTemplate)
	})

	it('ships gemini-docs with the Gemini API docs MCP server connected', () => {
		// The overrides agent creation applies must not drop the preset server.
		const def = resolve(geminiDocsTemplate, { name: 'My docs', timezone: 'Europe/Paris' })
		expect(def.mcp.servers).toEqual([
			{
				name: 'gemini-docs',
				url: 'https://gemini-api-docs-mcp.dev',
				transport: 'streamable-http',
				approval: 'always',
				elicitation: 'off',
			},
		])
		for (const server of def.mcp.servers) {
			expect(mcpUrlProblem(server.url, { hareHosts: ['hare.example.com'] })).toBeNull()
		}
		expect(def.tools.toolSearch).toBe(true)
		expect(def.tools.webSearch).toBe(false)
		expect(def.tools.webFetch).toBe(false)
		expect(geminiDocsTemplate.setup).toEqual([])
		expect(geminiDocsTemplate.secrets).toEqual([])
	})
})
