import { z } from 'zod'
import { capabilitiesOf, type Capability } from './capabilities'
import { maskEndpointCredentials, mcpUrlProblem, otlpEndpointProblem } from './mcp-url'
import { AgentDefinitionV1, type AgentDefinition, PROVIDER_DEFAULT } from './schema'

/** The file format an exported agent definition is written in. */
export const EXPORT_FORMAT = 'hare.agent-export'
export const EXPORT_VERSION = 1

export interface ExportEnvelope {
	format: typeof EXPORT_FORMAT
	version: typeof EXPORT_VERSION
	exportedAt: string
	definition: AgentDefinition
}

const ExportEnvelopeSchema = z.strictObject({
	format: z.literal(EXPORT_FORMAT),
	version: z.literal(EXPORT_VERSION),
	exportedAt: z.string(),
	definition: z.unknown(),
})

/**
 * The definition as it leaves an organization: fully resolved (defaults filled in by the
 * schema), with org-specific references removed. Sub-agent links point at other agents in the
 * same org, so they are dropped on export and re-added by hand after import. So are the agents
 * workflow steps name: those steps run on the agent that owns the workflow until one is chosen.
 */
export function buildExport(
	definition: AgentDefinition,
	options: { now?: Date } = {},
): ExportEnvelope {
	const parsed = AgentDefinitionV1.parse({
		...definition,
		subAgents: { ...definition.subAgents, agents: [] },
		workflows: clearWorkflowAgents(definition.workflows),
	})
	const def = parsed.tracing.endpoint
		? {
				...parsed,
				tracing: {
					...parsed.tracing,
					endpoint: maskEndpointCredentials(parsed.tracing.endpoint),
				},
			}
		: parsed
	return {
		format: EXPORT_FORMAT,
		version: EXPORT_VERSION,
		exportedAt: (options.now ?? new Date()).toISOString(),
		definition: def,
	}
}

/** How many sub-agent links an export drops (they are org-specific). */
export function droppedSubAgentCount(definition: AgentDefinition): number {
	return definition.subAgents.agents.length
}

/** How many workflow steps name an agent, which an export or import clears (it is org-specific). */
export function droppedWorkflowAgentCount(definition: AgentDefinition): number {
	let count = 0
	for (const workflow of definition.workflows) {
		for (const step of workflow.steps) {
			if (step.type === 'agent' && step.agentId !== undefined) count += 1
		}
	}
	return count
}

function clearWorkflowAgents(
	workflows: AgentDefinition['workflows'],
): AgentDefinition['workflows'] {
	return workflows.map((workflow) => ({
		...workflow,
		steps: workflow.steps.map((step) => {
			if (step.type !== 'agent') return step
			const { agentId: _, ...rest } = step
			return rest
		}),
	}))
}

/** Parses an exported file (already JSON-parsed). Throws an Error with a readable message. */
export function parseExportFile(value: unknown): AgentDefinition {
	const parsed = ExportEnvelopeSchema.safeParse(value)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		throw new Error(
			`Not a hare agent export: ${issue?.path.join('.') || 'file'}: ${issue?.message ?? 'invalid'}`,
		)
	}
	try {
		return AgentDefinitionV1.parse(parsed.data.definition)
	} catch (error) {
		if (error instanceof z.ZodError) {
			const issue = error.issues[0]
			throw new Error(
				`Exported definition is invalid: ${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
			)
		}
		throw error
	}
}

/** The live catalog entries an import is resolved against. First entry of each kind is the default. */
export interface ImportCatalog {
	/** `efforts`: the reasoning efforts the model takes; absent when unknown (a custom BYOK model). */
	chat: readonly { id: string; label: string; efforts?: readonly string[] }[]
	tts: readonly { id: string; label: string; speakers: readonly string[] }[]
	stt: readonly { id: string; label: string }[]
	live?: readonly { id: string; label: string; speakers: readonly string[] }[]
}

export type ImportNotice =
	| { kind: 'model-swapped'; field: string; from: string; to: string }
	| { kind: 'setting-reset'; field: string; from: string; to: string }
	| { kind: 'subagents-dropped'; count: number }
	/** `count` steps named another organization's agent and now run on the imported agent. */
	| { kind: 'workflow-agents-dropped'; count: number }

/**
 * Resolves an imported definition against the live catalog: a model the deployment does not
 * offer is swapped for the catalog default of its kind, a speaker or reasoning effort the
 * resolved model does not take is reset, and org-specific sub-agent links and workflow step agents
 * are dropped. Returns the resolved definition and the notices a preview should show.
 */
export function previewImport(
	definition: AgentDefinition,
	catalog: ImportCatalog,
): { definition: AgentDefinition; notices: ImportNotice[] } {
	const notices: ImportNotice[] = []
	const chatById = new Map(catalog.chat.map((m) => [m.id, m]))
	const ttsById = new Map(catalog.tts.map((m) => [m.id, m]))
	const sttIds = new Set(catalog.stt.map((m) => m.id))
	const swap = (
		field: string,
		current: string,
		offered: readonly { id: string }[],
		hasId: (id: string) => boolean,
	) => {
		if (offered.length === 0 || hasId(current)) return current
		notices.push({ kind: 'model-swapped', field, from: current, to: offered[0].id })
		return offered[0].id
	}
	const def: AgentDefinition = {
		...definition,
		model: {
			...definition.model,
			id: swap('model.id', definition.model.id, catalog.chat, (id) =>
				chatById.has(id),
			) as AgentDefinition['model']['id'],
			fallbackId: swap('model.fallbackId', definition.model.fallbackId, catalog.chat, (id) =>
				chatById.has(id),
			) as AgentDefinition['model']['fallbackId'],
		},
		voice: {
			...definition.voice,
			tts: {
				...definition.voice.tts,
				model: swap('voice.tts.model', definition.voice.tts.model, catalog.tts, (id) =>
					ttsById.has(id),
				) as AgentDefinition['voice']['tts']['model'],
			},
			stt: {
				...definition.voice.stt,
				model: swap('voice.stt.model', definition.voice.stt.model, catalog.stt, (id) =>
					sttIds.has(id),
				) as AgentDefinition['voice']['stt']['model'],
			},
		},
	}
	const effort = def.model.reasoningEffort
	const efforts = chatById.get(def.model.id)?.efforts
	if (effort !== PROVIDER_DEFAULT && efforts && !efforts.includes(effort)) {
		notices.push({
			kind: 'setting-reset',
			field: 'model.reasoningEffort',
			from: effort,
			to: PROVIDER_DEFAULT,
		})
		def.model.reasoningEffort = PROVIDER_DEFAULT
	}
	const isLiveMode = def.voice.mode === 'live' || def.voice.mode === 'dual'
	if (isLiveMode && catalog.live && catalog.live.length > 0) {
		const liveById = new Map(catalog.live.map((m) => [m.id, m]))
		def.voice.live = {
			...def.voice.live,
			model: swap('voice.live.model', def.voice.live.model, catalog.live, (id) =>
				liveById.has(id),
			) as AgentDefinition['voice']['live']['model'],
		}
		const liveSpeakers = liveById.get(def.voice.live.model)?.speakers ?? []
		if (liveSpeakers.length > 0 && !liveSpeakers.includes(def.voice.live.speaker)) {
			notices.push({
				kind: 'setting-reset',
				field: 'voice.live.speaker',
				from: def.voice.live.speaker,
				to: liveSpeakers[0],
			})
			def.voice.live.speaker = liveSpeakers[0]
		}
	}
	const { speaker } = def.voice.tts
	const speakers = ttsById.get(def.voice.tts.model)?.speakers ?? []
	if (speakers.length > 0 && !speakers.includes(speaker)) {
		notices.push({
			kind: 'setting-reset',
			field: 'voice.tts.speaker',
			from: speaker,
			to: speakers[0],
		})
		def.voice.tts.speaker = speakers[0]
	}
	if (def.subAgents.agents.length > 0) {
		notices.push({ kind: 'subagents-dropped', count: def.subAgents.agents.length })
		def.subAgents = { ...def.subAgents, agents: [] }
	}
	const workflowAgents = droppedWorkflowAgentCount(def)
	if (workflowAgents > 0) {
		notices.push({ kind: 'workflow-agents-dropped', count: workflowAgents })
		def.workflows = clearWorkflowAgents(def.workflows)
	}
	return { definition: def, notices }
}

/** Capabilities an imported definition switches on, for the import preview. */
export function importCapabilities(definition: AgentDefinition): Capability[] {
	return [...capabilitiesOf(definition)]
}

/** What an import will enable, in plain terms, for the capability preview. */
export interface ImportPreviewSummary {
	name: string
	model: { id: string; fallbackId: string; reasoningEffort: string }
	voice: { enabled: boolean; ttsModel: string; sttModel: string; speaker: string }
	tools: string[]
	mcpServers: { name: string; url: string; approval: string }[]
	capabilities: Capability[]
}

/** Summarizes a resolved definition for the import preview (tools, MCP servers, voice, model). */
export function importPreviewSummary(definition: AgentDefinition): ImportPreviewSummary {
	const tools: string[] = []
	if (definition.tools.toolSearch) tools.push('tool-search')
	if (definition.tools.webSearch) tools.push('web-search')
	if (definition.tools.webFetch) tools.push('web-fetch')
	if (definition.tools.reminders) tools.push('reminders')
	if (definition.tools.historySearch) tools.push('history-search')
	if (definition.tools.workspace) tools.push('workspace')
	if (definition.tools.codeExecution) tools.push('code-execution')
	if (definition.tools.browser) tools.push('browser')
	if (definition.tools.async.enabled) tools.push('async-tools')
	return {
		name: definition.name,
		model: {
			id: definition.model.id,
			fallbackId: definition.model.fallbackId,
			reasoningEffort: definition.model.reasoningEffort,
		},
		voice: {
			enabled: definition.voice.enabled,
			ttsModel: definition.voice.tts.model,
			sttModel: definition.voice.stt.model,
			speaker: definition.voice.tts.speaker,
		},
		tools,
		mcpServers: definition.mcp.servers.map((server) => ({
			name: server.name,
			url: server.url,
			approval: server.approval ?? 'auto',
		})),
		capabilities: importCapabilities(definition),
	}
}

/** MCP and OTLP endpoint URL problems for an imported definition, using the same rules as a save. */
export function importMcpProblems(
	definition: AgentDefinition,
	options: { hareHosts: readonly string[] },
): string[] {
	const problems = definition.mcp.servers.flatMap((server) => {
		const problem = mcpUrlProblem(server.url, options)
		return problem ? [`MCP server ${server.name}: ${problem}.`] : []
	})
	if (definition.tracing.endpoint) {
		const problem = otlpEndpointProblem(definition.tracing.endpoint, options)
		if (problem) problems.push(`OTLP endpoint: ${problem}.`)
	}
	return problems
}
