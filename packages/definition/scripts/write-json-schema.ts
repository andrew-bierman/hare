// Regenerates the committed JSON Schemas native clients consume. A test fails when they are stale.
import { agentDefinitionJsonSchema } from '../src/json-schema'

for (const io of ['output', 'input'] as const) {
	const file = new URL(
		`../schema/agent-definition.v1${io === 'input' ? '.input' : ''}.schema.json`,
		import.meta.url,
	)
	await Bun.write(file, `${JSON.stringify(agentDefinitionJsonSchema(io), null, '\t')}\n`)
}
