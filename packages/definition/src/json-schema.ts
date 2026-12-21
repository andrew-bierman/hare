import { z } from 'zod'
import { AgentDefinitionV1 } from './schema'

/**
 * JSON Schema (draft 2020-12) for native clients. `output` is a stored definition as hare serves it (every
 * field present); `input` is what hare accepts on save (defaulted fields optional). Refinements that JSON Schema
 * can't express (compaction ordering, time zone validity) are enforced on save.
 */
export function agentDefinitionJsonSchema(io: 'input' | 'output' = 'output') {
	return z.toJSONSchema(AgentDefinitionV1, { io, target: 'draft-2020-12' })
}
