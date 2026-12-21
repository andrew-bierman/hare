import type {
	AgentDefinitionInput,
	Capability,
	DeepPartial,
	JsonPointer,
	TemplateDefinition,
} from '@hare/definition'

export type { Capability, DeepPartial, JsonPointer }

export type TemplateCategory =
	'general' | 'research' | 'productivity' | 'voice' | 'integrations' | 'support' | 'developer'

export type TemplateHost = 'chat' | 'task' | 'mcp'

/** Known post-create checklist steps (`04-templates.md` §2–§3). */
export const SETUP_STEPS = ['add-mcp-server', 'enable-voice', 'fill-block:product'] as const
export type SetupStep = (typeof SETUP_STEPS)[number]

export interface TemplateSecret {
	name: string
	label: string
}

export interface TemplateUpstream {
	repo: string
	path: string
	commit: string
}

/**
 * Full template metadata (`04-templates.md` §2). Extends `TemplateDefinition` so templates
 * pass straight to `@hare/definition`'s `resolve()`.
 */
export interface Template extends TemplateDefinition {
	id: string
	version: number
	title: string
	description: string
	category: TemplateCategory
	host: TemplateHost
	requires: readonly Capability[]
	definition: DeepPartial<AgentDefinitionInput>
	locked: readonly JsonPointer[]
	setup: readonly SetupStep[]
	starters: readonly string[]
	secrets: readonly TemplateSecret[]
	extension?: { entry: string }
	upstream?: TemplateUpstream
}
