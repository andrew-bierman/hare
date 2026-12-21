// Pure helpers for template setup checklists: whether the effective definition satisfies each step.
import type { AgentDefinition } from '@hare/definition'
import type { SetupStep } from '@hare/templates'

const FILL_BLOCK_PREFIX = 'fill-block:'

/** Returns true when the agent's effective definition satisfies a template setup step. */
export function isSetupStepSatisfied(
	step: SetupStep | (string & {}),
	definition: AgentDefinition,
): boolean {
	if (step === 'add-mcp-server') return definition.mcp.servers.length > 0
	if (step === 'enable-voice') return definition.voice.enabled
	if (step.startsWith(FILL_BLOCK_PREFIX)) {
		const label = step.slice(FILL_BLOCK_PREFIX.length)
		const block = definition.blocks.find((b) => b.label === label)
		return Boolean(block && block.initial.trim().length > 0)
	}
	return false
}

export function describeSetupStep(step: SetupStep | (string & {})): {
	title: string
	description: string
} {
	if (step === 'add-mcp-server') {
		return {
			title: 'Add an MCP server',
			description: 'Connect at least one remote MCP server and save.',
		}
	}
	if (step === 'enable-voice') {
		return {
			title: 'Enable voice',
			description: 'Turn on voice calls for this agent.',
		}
	}
	if (step.startsWith(FILL_BLOCK_PREFIX)) {
		const label = step.slice(FILL_BLOCK_PREFIX.length)
		return {
			title: `Fill in the "${label}" block`,
			description: `Add content to the ${label} context block and save.`,
		}
	}
	return {
		title: step,
		description: 'Complete this setup step.',
	}
}

export function setupStepSummary(steps: readonly SetupStep[], definition: AgentDefinition) {
	const items = steps.map((step) => ({
		step,
		done: isSetupStepSatisfied(step, definition),
		...describeSetupStep(step),
	}))
	const doneCount = items.filter((item) => item.done).length
	return {
		items,
		doneCount,
		total: items.length,
		allDone: items.length > 0 && doneCount === items.length,
	}
}
