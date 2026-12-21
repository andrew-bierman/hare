import { type Capability, LIVE_CAPABILITIES } from '@hare/definition'
import { assistantTemplate } from './assistant/template'
import { notesTemplate } from './notes/template'
import { plannerTemplate } from './planner/template'
import { supportTemplate } from './support/template'
import type { Template } from './types'
import { webResearcherTemplate } from './web-researcher/template'

export const TEMPLATES: readonly Template[] = [
	assistantTemplate,
	webResearcherTemplate,
	notesTemplate,
	plannerTemplate,
	supportTemplate,
]

export function getTemplate(id: string): Template | undefined {
	return TEMPLATES.find((template) => template.id === id)
}

/** Templates whose required capabilities are all live. */
export function offeredTemplates(
	live: ReadonlySet<Capability> = LIVE_CAPABILITIES,
): readonly Template[] {
	return TEMPLATES.filter((template) => template.requires.every((cap) => live.has(cap)))
}
