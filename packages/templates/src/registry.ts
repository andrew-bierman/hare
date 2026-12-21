import { type Capability, LIVE_CAPABILITIES } from '@hare/definition'
import { assistantTemplate } from './assistant/template'
import type { Template } from './types'

export const TEMPLATES: readonly Template[] = [assistantTemplate]

export function getTemplate(id: string): Template | undefined {
	return TEMPLATES.find((template) => template.id === id)
}

/** Templates whose required capabilities are all live. */
export function offeredTemplates(
	live: ReadonlySet<Capability> = LIVE_CAPABILITIES,
): readonly Template[] {
	return TEMPLATES.filter((template) => template.requires.every((cap) => live.has(cap)))
}
