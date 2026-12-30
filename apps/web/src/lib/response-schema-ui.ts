// Pure helpers for Response Schema starter presets, byte-budget diagnostics, tool approval summaries, and context block budgets.
import type { AgentDefinition } from '@hare/definition'
import { TOOL_GROUPS } from '@/lib/agent-tools'
import { type ContextBlock, MAX_CONTEXT_BLOCKS } from '@/lib/context-blocks'

export const MAX_RESPONSE_SCHEMA_BYTES = 16_384

export interface ResponseSchemaPreset {
	id: string
	label: string
	description: string
	schema: Record<string, unknown>
}

export const RESPONSE_SCHEMA_PRESETS: readonly ResponseSchemaPreset[] = [
	{
		id: 'summary',
		label: 'Summary',
		description: 'Headline summary with key bullet points',
		schema: {
			type: 'object',
			properties: {
				summary: { type: 'string' },
				highlights: { type: 'array', items: { type: 'string' } },
			},
			required: ['summary', 'highlights'],
			additionalProperties: false,
		},
	},
	{
		id: 'classification',
		label: 'Classification',
		description: 'Category label, confidence score, and short rationale',
		schema: {
			type: 'object',
			properties: {
				category: { type: 'string' },
				confidence: { type: 'number', minimum: 0, maximum: 1 },
				reason: { type: 'string' },
			},
			required: ['category', 'confidence', 'reason'],
			additionalProperties: false,
		},
	},
	{
		id: 'action-items',
		label: 'Action items',
		description: 'Structured list of tasks with owners and priorities',
		schema: {
			type: 'object',
			properties: {
				items: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							task: { type: 'string' },
							owner: { type: 'string' },
							priority: { type: 'string', enum: ['low', 'medium', 'high'] },
						},
						required: ['task', 'priority'],
						additionalProperties: false,
					},
				},
			},
			required: ['items'],
			additionalProperties: false,
		},
	},
]

export interface ResponseSchemaStats {
	bytes: number
	maxBytes: number
	percent: number
	overLimit: boolean
	rootType: string | null
	propertyCount: number | null
	requiredCount: number | null
}

/** Measures UTF-8 byte budget and top-level schema structure for the response schema editor. */
export function inspectResponseSchema(
	text: string,
	value: Record<string, unknown> | null,
): ResponseSchemaStats {
	const bytes = new TextEncoder().encode(text).byteLength
	const percent = Math.min(100, Math.round((bytes / MAX_RESPONSE_SCHEMA_BYTES) * 100))
	const rootType = value && typeof value.type === 'string' ? value.type : null
	const properties =
		value &&
		typeof value.properties === 'object' &&
		value.properties !== null &&
		!Array.isArray(value.properties)
			? Object.keys(value.properties).length
			: null
	const required = value && Array.isArray(value.required) ? value.required.length : null

	return {
		bytes,
		maxBytes: MAX_RESPONSE_SCHEMA_BYTES,
		percent,
		overLimit: bytes > MAX_RESPONSE_SCHEMA_BYTES,
		rootType,
		propertyCount: properties,
		requiredCount: required,
	}
}

/** Formats bytes concisely (`512 B`, `2.4 KiB`). */
export function formatSchemaBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	return `${(bytes / 1024).toFixed(1)} KiB`
}

export interface ToolCapabilitiesSummary {
	total: number
	enabled: number
	alwaysCount: number
	askCount: number
	offCount: number
}

/** Counts enabled, Always, Ask, and Off tool groups for the Capabilities header strip. */
export function summarizeToolCapabilities(
	tools: AgentDefinition['tools'],
): ToolCapabilitiesSummary {
	let alwaysCount = 0
	let askCount = 0
	let offCount = 0

	for (const [name] of TOOL_GROUPS) {
		if (!tools[name]) {
			offCount += 1
		} else if (tools.approval[name] === 'ask') {
			askCount += 1
		} else {
			alwaysCount += 1
		}
	}

	return {
		total: TOOL_GROUPS.length,
		enabled: alwaysCount + askCount,
		alwaysCount,
		askCount,
		offCount,
	}
}

export interface ContextBlocksBudget {
	count: number
	maxCount: number
	writableCount: number
	readOnlyCount: number
	totalMaxTokens: number
	totalInitialChars: number
}

/** Aggregates custom context block token allocations and initial content size. */
export function summarizeContextBlocks(blocks: readonly ContextBlock[]): ContextBlocksBudget {
	let writableCount = 0
	let totalMaxTokens = 0
	let totalInitialChars = 0

	for (const block of blocks) {
		if (block.writable) writableCount += 1
		if (Number.isFinite(block.maxTokens)) totalMaxTokens += block.maxTokens
		totalInitialChars += block.initial.length
	}

	return {
		count: blocks.length,
		maxCount: MAX_CONTEXT_BLOCKS,
		writableCount,
		readOnlyCount: blocks.length - writableCount,
		totalMaxTokens,
		totalInitialChars,
	}
}
