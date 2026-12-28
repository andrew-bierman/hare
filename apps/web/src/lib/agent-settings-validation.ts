// The agent settings form validator: the same AgentDefinitionV1 schema the server parses with, plus
// the context-block label checks that depend on sibling blocks.
import { AgentDefinitionV1, type AgentDefinition } from '@hare/definition'
import { contextBlockLabelProblem } from './context-blocks'

/** The field name TanStack Form mounts for a schema issue path, e.g. `blocks[0].label`. */
function fieldName(path: ReadonlyArray<PropertyKey>) {
	return path.reduce<string>((name, segment) => {
		if (typeof segment === 'number') return `${name}[${segment}]`
		const key = String(segment)
		return name ? `${name}.${key}` : key
	}, '')
}

/** Field errors keyed by path, or undefined when the definition is valid. */
export function validateAgentDefinition({ value }: { value: AgentDefinition }) {
	const parsed = AgentDefinitionV1.safeParse(value)
	const fields: Record<string, string> = {}
	if (!parsed.success) {
		for (const issue of parsed.error.issues) {
			const name = fieldName(issue.path)
			if (!(name in fields)) fields[name] = issue.message
		}
	}
	value.blocks.forEach((block, i) => {
		const problem = contextBlockLabelProblem(value.blocks, block.label, i)
		if (problem) fields[`blocks[${i}].label`] = problem
	})
	return Object.keys(fields).length > 0 ? { fields } : undefined
}
