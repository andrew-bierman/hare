import { type Capability, LIVE_CAPABILITIES } from '@hare/definition'
import { approvalReportTemplate } from './approval-report/template'
import { assistantTemplate } from './assistant/template'
import { browserAgentTemplate } from './browser-agent/template'
import { coderTemplate } from './coder/template'
import { geminiDocsTemplate } from './gemini-docs/template'
import { hareGuideTemplate } from './hare-guide/template'
import { mcpConnectorTemplate } from './mcp-connector/template'
import { notesTemplate } from './notes/template'
import { plannerTemplate } from './planner/template'
import { supportTemplate } from './support/template'
import type { Template, TemplateKind } from './types'
import { voiceAssistantTemplate } from './voice-assistant/template'
import { webResearcherTemplate } from './web-researcher/template'
import { workerTemplate } from './worker/template'

export const MAX_TEMPLATE_DESCRIPTION_LENGTH = 200

export const TEMPLATES: readonly Template[] = [
	assistantTemplate,
	webResearcherTemplate,
	notesTemplate,
	plannerTemplate,
	supportTemplate,
	hareGuideTemplate,
	mcpConnectorTemplate,
	geminiDocsTemplate,
	voiceAssistantTemplate,
	coderTemplate,
	browserAgentTemplate,
	approvalReportTemplate,
	workerTemplate,
]

/** Returns the effective kind of a template, defaulting to `'agent'`. */
export function templateKindOf(template: Template): TemplateKind {
	return template.kind ?? 'agent'
}

export function getTemplate(id: string): Template | undefined {
	return TEMPLATES.find((template) => template.id === id)
}

export interface OfferedTemplatesOptions {
	/** Filter by kind (`'agent'` by default so connectors/workers stay out of the main agent gallery). */
	kind?: TemplateKind | readonly TemplateKind[] | 'all'
}

/** Templates whose required capabilities are all live, filtered by kind (default `'agent'`). */
export function offeredTemplates(
	live: ReadonlySet<Capability> = LIVE_CAPABILITIES,
	options: OfferedTemplatesOptions = {},
): readonly Template[] {
	const kindFilter = options.kind ?? 'agent'
	return TEMPLATES.filter((template) => {
		if (!template.requires.every((cap) => live.has(cap))) return false
		if (kindFilter === 'all') return true
		const kind = templateKindOf(template)
		return Array.isArray(kindFilter) ? kindFilter.includes(kind) : kind === kindFilter
	})
}

/** Live agent-kind templates for the primary Agent Gallery. */
export function agentTemplates(
	live: ReadonlySet<Capability> = LIVE_CAPABILITIES,
): readonly Template[] {
	return offeredTemplates(live, { kind: 'agent' })
}

/** Live worker-kind templates for subagent execution. */
export function workerTemplates(
	live: ReadonlySet<Capability> = LIVE_CAPABILITIES,
): readonly Template[] {
	return offeredTemplates(live, { kind: 'worker' })
}

/** Live integration/connector templates. */
export function integrationTemplates(
	live: ReadonlySet<Capability> = LIVE_CAPABILITIES,
): readonly Template[] {
	return offeredTemplates(live, { kind: 'integration' })
}

export interface TemplateValidationResult {
	errors: string[]
	warnings: string[]
}

/** Validates template registry invariants: unique IDs/names and description length warnings. */
export function validateTemplateRegistry(
	templates: readonly Template[] = TEMPLATES,
): TemplateValidationResult {
	const errors: string[] = []
	const warnings: string[] = []
	const seenIds = new Set<string>()
	const seenTitles = new Set<string>()

	for (const template of templates) {
		if (seenIds.has(template.id)) {
			errors.push(`Duplicate template id: ${template.id}`)
		}
		seenIds.add(template.id)

		const normalizedTitle = template.title.trim().toLowerCase()
		if (seenTitles.has(normalizedTitle)) {
			errors.push(`Duplicate template title: ${template.title}`)
		}
		seenTitles.add(normalizedTitle)

		if (template.description.length > MAX_TEMPLATE_DESCRIPTION_LENGTH) {
			warnings.push(
				`Template "${template.id}" description exceeds ${MAX_TEMPLATE_DESCRIPTION_LENGTH} characters (${template.description.length}).`,
			)
		}
	}

	return { errors, warnings }
}
