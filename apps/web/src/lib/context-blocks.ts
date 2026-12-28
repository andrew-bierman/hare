// Defaults and checks for the context-block editor. Kept pure so the UI's generated blocks and
// validation messages are testable.
import type { AgentDefinition } from '@hare/definition'

export type ContextBlock = AgentDefinition['blocks'][number]

/** Schema limit: `AgentDefinitionV1.blocks` holds at most this many custom blocks. */
export const MAX_CONTEXT_BLOCKS = 4

/** Schema pattern for a block label. */
export const CONTEXT_BLOCK_LABEL_PATTERN = /^[a-z][a-z0-9_]{0,31}$/

/** Labels `HareChat.configureContext` already registers; a custom block must not reuse them. */
export const RESERVED_CONTEXT_BLOCK_LABELS = ['role', 'memory'] as const

export const CONTEXT_BLOCK_LABEL_HINT =
	'Lowercase name the model refers to this block by, e.g. customer_notes. Letters, digits and underscores, starting with a letter (max 32 characters).'

/** A new custom block that passes `AgentDefinitionV1` validation with an unused label and schema defaults. */
export function nextContextBlock(blocks: readonly ContextBlock[]): ContextBlock {
	const taken = new Set<string>([
		...RESERVED_CONTEXT_BLOCK_LABELS,
		...blocks.map((block) => block.label),
	])
	let n = 1
	while (taken.has(`context_${n}`)) n++
	return {
		label: `context_${n}`,
		description: '',
		maxTokens: 1_000,
		writable: true,
		initial: '',
	}
}

/** What the agent actually receives for the current custom context blocks. */
export function contextBlocksEffectiveLabel(blocks: readonly ContextBlock[]): string {
	if (blocks.length === 0) return 'Effective: no custom context blocks.'
	const writable = blocks.filter((block) => block.writable).length
	const readOnly = blocks.length - writable
	return `Effective: ${blocks.length} custom context block${blocks.length === 1 ? '' : 's'} (${writable} writable, ${readOnly} read-only).`
}

/** Why a block's label is rejected before the schema does, or `null` when it is usable. */
export function contextBlockLabelProblem(
	blocks: readonly ContextBlock[],
	label: string,
	index: number,
): string | null {
	if ((RESERVED_CONTEXT_BLOCK_LABELS as readonly string[]).includes(label))
		return `"${label}" is reserved for a built-in block. Choose another label.`
	if (!CONTEXT_BLOCK_LABEL_PATTERN.test(label))
		return 'Use lowercase letters, digits and underscores, starting with a letter (max 32 characters).'
	if (blocks.some((block, i) => i !== index && block.label === label))
		return `Another block already uses the label "${label}".`
	return null
}
