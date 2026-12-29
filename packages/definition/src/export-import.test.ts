import { describe, expect, it } from 'vitest'
import {
	buildExport,
	droppedSubAgentCount,
	droppedWorkflowAgentCount,
	importCapabilities,
	importMcpProblems,
	importPreviewSummary,
	parseExportFile,
	previewImport,
	type ImportCatalog,
} from './export-import'
import { parseDefinition } from './schema'

const base = parseDefinition({
	name: 'Helper',
	model: { id: '@cf/test/chat' },
	instructions: 'Be helpful.',
})

const catalog: ImportCatalog = {
	chat: [{ id: '@cf/test/chat', label: 'Chat', efforts: ['low'] }],
	tts: [{ id: '@cf/test/tts', label: 'TTS', speakers: ['asteria'] }],
	stt: [{ id: '@cf/test/stt', label: 'STT' }],
}

describe('export/import', () => {
	it('round-trips a definition through the export envelope', () => {
		const envelope = buildExport(base, { now: new Date('2026-01-01T00:00:00Z') })
		expect(envelope.format).toBe('hare.agent-export')
		expect(envelope.version).toBe(1)
		expect(envelope.exportedAt).toBe('2026-01-01T00:00:00.000Z')
		expect(parseExportFile(envelope)).toEqual(base)
	})

	it('rejects malformed files', () => {
		expect(() => parseExportFile(null)).toThrow('Not a hare agent export')
		expect(() =>
			parseExportFile({ format: 'other', version: 1, exportedAt: 'x', definition: {} }),
		).toThrow('Not a hare agent export')
		expect(() =>
			parseExportFile({
				format: 'hare.agent-export',
				version: 1,
				exportedAt: 'x',
				definition: { name: 'x' },
			}),
		).toThrow('Exported definition is invalid')
	})

	it('drops org-specific sub-agent links on export', () => {
		const withSubs = parseDefinition({
			...base,
			subAgents: { agents: [{ agentId: 'agent_abc', mode: 'wait' }] },
		})
		expect(droppedSubAgentCount(withSubs)).toBe(1)
		const envelope = buildExport(withSubs)
		expect(envelope.definition.subAgents.agents).toEqual([])
		expect(JSON.stringify(envelope)).not.toContain('agent_abc')
	})

	it('clears the agents workflow steps name on export and import', () => {
		const withAgents = parseDefinition({
			...base,
			model: { id: '@cf/test/chat', fallbackId: '@cf/test/chat' },
			voice: { tts: { model: '@cf/test/tts' }, stt: { model: '@cf/test/stt' } },
			workflows: [
				{
					name: 'flow',
					steps: [
						{ id: 'a', type: 'agent', agentId: 'agent_abc', prompt: 'Go', retries: 4 },
						{ id: 'b', type: 'agent', prompt: 'Go', needs: ['a'] },
						{ id: 'c', type: 'sleep', minutes: 5, needs: ['b'] },
					],
				},
				{
					name: 'other',
					steps: [{ id: 'a', type: 'agent', agentId: 'agent_xyz', prompt: 'Go' }],
				},
			],
		})
		expect(droppedWorkflowAgentCount(withAgents)).toBe(2)
		const envelope = buildExport(withAgents)
		expect(JSON.stringify(envelope)).not.toMatch(/agent_abc|agent_xyz/)
		expect(envelope.definition.workflows[0]?.steps[0]).toMatchObject({ prompt: 'Go', retries: 4 })
		expect(envelope.definition.workflows[0]?.steps.slice(1)).toEqual(
			withAgents.workflows[0]?.steps.slice(1),
		)

		const { definition, notices } = previewImport(withAgents, catalog)
		expect(notices).toEqual([{ kind: 'workflow-agents-dropped', count: 2 }])
		expect(definition.workflows).toEqual(envelope.definition.workflows)
		expect(droppedWorkflowAgentCount(withAgents)).toBe(2)
		expect(previewImport(definition, catalog).notices).toEqual([])
	})

	it('swaps models not in the live catalog for the catalog default', () => {
		const def = parseDefinition({
			...base,
			model: { id: '@cf/other/chat', fallbackId: '@cf/other/fallback' },
			voice: { tts: { model: '@cf/other/tts', speaker: 'x' }, stt: { model: '@cf/other/stt' } },
		})
		const { definition, notices } = previewImport(def, catalog)
		expect(definition.model.id).toBe('@cf/test/chat')
		expect(definition.model.fallbackId).toBe('@cf/test/chat')
		expect(definition.voice.tts.model).toBe('@cf/test/tts')
		expect(definition.voice.stt.model).toBe('@cf/test/stt')
		expect(notices).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'model-swapped',
					field: 'model.id',
					from: '@cf/other/chat',
				}),
				expect.objectContaining({ kind: 'model-swapped', field: 'voice.tts.model' }),
			]),
		)
	})

	it('resets a speaker or reasoning effort the resolved models do not take', () => {
		const def = parseDefinition({
			...base,
			model: { id: '@cf/test/chat', fallbackId: '@cf/test/chat', reasoningEffort: 'high' },
			voice: { tts: { model: '@cf/other/tts', speaker: 'x' }, stt: { model: '@cf/test/stt' } },
		})
		const { definition, notices } = previewImport(def, catalog)
		expect(definition.model.reasoningEffort).toBe('provider-default')
		expect(definition.voice.tts.speaker).toBe('asteria')
		expect(notices).toEqual([
			expect.objectContaining({ kind: 'model-swapped', field: 'voice.tts.model' }),
			{
				kind: 'setting-reset',
				field: 'model.reasoningEffort',
				from: 'high',
				to: 'provider-default',
			},
			{ kind: 'setting-reset', field: 'voice.tts.speaker', from: 'x', to: 'asteria' },
		])
		// The caller's definition is left as it was.
		expect(def.voice.tts.speaker).toBe('x')
	})

	it('keeps offered models and reports capabilities', () => {
		const def = parseDefinition({
			...base,
			model: { id: '@cf/test/chat', fallbackId: '@cf/test/chat' },
			voice: { tts: { model: '@cf/test/tts', speaker: 'asteria' }, stt: { model: '@cf/test/stt' } },
		})
		const { definition, notices } = previewImport(def, catalog)
		expect(definition.model.id).toBe('@cf/test/chat')
		expect(notices).toEqual([])
		expect(importCapabilities(definition)).toContain('chat')
	})

	it('lists the browser among the tools and capabilities only when it is on', () => {
		const on = parseDefinition({ ...base, tools: { ...base.tools, browser: true } })
		expect(importPreviewSummary(on).tools).toContain('browser')
		expect(importCapabilities(on)).toContain('browser')
		expect(importPreviewSummary(base).tools).not.toContain('browser')
		expect(importCapabilities(base)).not.toContain('browser')
	})

	it('round-trips the browser engine through export and import', () => {
		const def = parseDefinition({
			...base,
			tools: { ...base.tools, browser: true, browserEngine: 'kitesurf' },
		})
		const file: unknown = JSON.parse(JSON.stringify(buildExport(def)))
		const { definition } = previewImport(parseExportFile(file), catalog)
		expect(definition.tools).toEqual(def.tools)
		expect(definition.tools.browserEngine).toBe('kitesurf')
	})

	it('flags MCP URLs that are not public https hosts', () => {
		const def = parseDefinition({
			...base,
			mcp: { servers: [{ name: 'bad', url: 'https://10.0.0.1/mcp' }] },
		})
		expect(importMcpProblems(def, { hareHosts: ['hare.example.com'] })).toHaveLength(1)
		expect(importMcpProblems(def, { hareHosts: ['hare.example.com'] })[0]).toContain('bad')
	})

	it('includes async-tools in importPreviewSummary when tools.async.enabled is true', () => {
		const off = parseDefinition(base)
		expect(importPreviewSummary(off).tools).not.toContain('async-tools')

		const on = parseDefinition({
			...base,
			tools: { async: { enabled: true, tools: ['web_fetch'] } },
		})
		expect(importPreviewSummary(on).tools).toContain('async-tools')
	})
})
