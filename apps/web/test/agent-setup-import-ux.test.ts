import { AgentDefinitionV1 } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SetupChecklist } from '../src/components/agent-configure-pane'
import {
	type ImportAgentPreview,
	ImportPreviewSummary,
} from '../src/components/agent-export-import'
import {
	classifyImportNotice,
	formatImportFileBytes,
	setupProgressPercent,
	summarizeImportPreview,
} from '../src/lib/agent-setup-import-ux'

const samplePreview: ImportAgentPreview = {
	definition: { name: 'Support Bot', model: { id: 'openai/gpt-5' } },
	capabilities: ['web-search'],
	notices: [
		{
			kind: 'model-swapped',
			field: 'model.fallbackId',
			from: 'old/model',
			to: 'openai/gpt-5-mini',
		},
		{ kind: 'subagents-dropped', count: 2 },
		{ kind: 'setting-reset', field: 'reasoningEffort', from: 'high', to: 'provider-default' },
	],
	preview: {
		name: 'Support Bot',
		model: {
			id: 'openai/gpt-5',
			fallbackId: 'openai/gpt-5-mini',
			reasoningEffort: 'provider-default',
		},
		voice: {
			enabled: true,
			ttsModel: 'tts-1',
			sttModel: 'stt-1',
			speaker: 'asteria',
		},
		tools: ['web-search', 'code-execution'],
		mcpServers: [{ name: 'docs', url: 'https://docs.example.com/mcp', approval: 'ask' }],
		capabilities: ['web-search'],
	},
}

describe('agent-setup-import-ux pure helpers', () => {
	it('classifies import notices and summarizes preview capabilities', () => {
		expect(classifyImportNotice({ kind: 'subagents-dropped', count: 2 })).toEqual({
			severity: 'warning',
			badge: 'Sub-agents dropped',
			text: '2 sub-agent link(s) will be dropped — they belong to another organization.',
		})
		expect(
			classifyImportNotice({
				kind: 'setting-reset',
				field: 'reasoningEffort',
				from: 'high',
				to: 'provider-default',
			}).severity,
		).toBe('info')

		expect(summarizeImportPreview(samplePreview)).toEqual({
			toolCount: 2,
			mcpServerCount: 1,
			noticeCount: 3,
			warningCount: 2,
			hasModelFallback: true,
			hasVoice: true,
			hasDroppedLinks: true,
			hasModelChanges: true,
		})
	})

	it('computes setup checklist percentages and formats file sizes safely', () => {
		expect(setupProgressPercent(0, 0)).toBe(0)
		expect(setupProgressPercent(1, 3)).toBe(33)
		expect(setupProgressPercent(3, 3)).toBe(100)
		expect(setupProgressPercent(5, 3)).toBe(100)

		expect(formatImportFileBytes(512)).toBe('512 B')
		expect(formatImportFileBytes(2048)).toBe('2.0 KB')
		expect(formatImportFileBytes(25_600)).toBe('25 KB')
		expect(formatImportFileBytes(1_572_864)).toBe('1.5 MB')
	})
})

describe('ImportPreviewSummary and SetupChecklist SSR markup', () => {
	it('renders structured capability pills, MCP server badges, and classified notices', () => {
		const html = renderToStaticMarkup(
			createElement(ImportPreviewSummary, { preview: samplePreview }),
		)
		expect(html).toContain('data-import-preview-summary')
		expect(html).toContain('Support Bot')
		expect(html).toContain('2 tools')
		expect(html).toContain('1 MCP server')
		expect(html).toContain('Voice')
		expect(html).toContain('2 changes')
		expect(html).toContain('data-import-preview-notices')
		expect(html).toContain('Model swapped:')
		expect(html).toContain('Sub-agents dropped:')
		expect(html).toContain('Show JSON')
	})

	it('renders setup checklist progress bar for partial and completed states', () => {
		const def = AgentDefinitionV1.parse({
			name: 'Starter',
			model: { id: '@cf/google/gemma-4-26b-a4b-it' },
			instructions: 'Help.',
		})
		const partialHtml = renderToStaticMarkup(
			createElement(SetupChecklist, {
				steps: ['enable-voice', 'add-mcp-server'],
				definition: def,
				focusOnInitialComplete: false,
			}),
		)
		expect(partialHtml).toContain('data-setup-checklist')
		expect(partialHtml).toContain('role="progressbar"')
		expect(partialHtml).toContain('aria-valuenow="50"')
		expect(partialHtml).toContain('1 remaining')

		const completeDef = AgentDefinitionV1.parse({
			...def,
			mcp: { servers: [{ name: 'docs', url: 'https://docs.example.com/mcp' }] },
		})
		const doneHtml = renderToStaticMarkup(
			createElement(SetupChecklist, {
				steps: ['enable-voice', 'add-mcp-server'],
				definition: completeDef,
				focusOnInitialComplete: false,
			}),
		)
		expect(doneHtml).toContain('aria-valuenow="100"')
		expect(doneHtml).toContain('Ready')
	})
})
