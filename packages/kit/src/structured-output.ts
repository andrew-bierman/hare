// Server-side responseSchema validation and AI SDK Output builder (workerd-safe via @cfworker/json-schema).
import { type Schema, type SchemaDraft, Validator } from '@cfworker/json-schema'
import { jsonSchema, Output } from 'ai'
import { type ResponseJsonSchema, responseSchemaProblem } from './structured-output-schema'

export * from './structured-output-schema'

function draftFor(schema: ResponseJsonSchema): SchemaDraft {
	const declared = schema.$schema
	if (typeof declared === 'string') {
		if (declared.includes('draft-07')) return '7'
		if (declared.includes('2019-09')) return '2019-09'
		if (declared.includes('draft-04')) return '4'
	}
	return '2020-12'
}

const TILDE_1_RE = /~1/g
const TILDE_0_RE = /~0/g

function unescapePointerToken(token: string): string {
	return token.includes('~') ? token.replace(TILDE_1_RE, '/').replace(TILDE_0_RE, '~') : token
}

function resolveLocalPointer(root: ResponseJsonSchema, ref: string): boolean {
	if (ref === '#') return true
	if (!ref.startsWith('#/')) return false
	let cur: unknown = root
	let start = 2
	for (;;) {
		const slash = ref.indexOf('/', start)
		const rawPart = slash === -1 ? ref.slice(start) : ref.slice(start, slash)
		const part = unescapePointerToken(rawPart)
		if (Array.isArray(cur)) {
			const idx = Number(part)
			if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return false
			cur = cur[idx]
		} else if (typeof cur === 'object' && cur !== null && Object.hasOwn(cur, part)) {
			cur = (cur as Record<string, unknown>)[part]
		} else {
			return false
		}
		if (slash === -1) break
		start = slash + 1
	}
	return cur !== undefined
}

const compiledValidatorCache = new WeakMap<
	ResponseJsonSchema,
	{ draft: SchemaDraft; validator: Validator }
>()
const compiledArrayElementCache = new WeakMap<
	ResponseJsonSchema,
	{ draft: SchemaDraft; elementSchema: ResponseJsonSchema; validator: Validator }
>()

function getCompiledValidator(schema: ResponseJsonSchema, draft: SchemaDraft): Validator {
	const cached = compiledValidatorCache.get(schema)
	if (cached && cached.draft === draft) return cached.validator
	const validator = new Validator(schema as Schema, draft, false)
	compiledValidatorCache.set(schema, { draft, validator })
	return validator
}

function findUnresolvedRef(
	root: ResponseJsonSchema,
	value: unknown,
	verifiedRefs: Set<string> = new Set(),
): string | null {
	if (Array.isArray(value)) {
		for (const item of value) {
			const bad = findUnresolvedRef(root, item, verifiedRefs)
			if (bad) return bad
		}
		return null
	}
	if (typeof value !== 'object' || value === null) return null
	const record = value as Record<string, unknown>
	if (typeof record.$ref === 'string' && !verifiedRefs.has(record.$ref)) {
		if (!resolveLocalPointer(root, record.$ref)) return record.$ref
		verifiedRefs.add(record.$ref)
	}
	for (const key in record) {
		if (!Object.hasOwn(record, key)) continue
		const bad = findUnresolvedRef(root, record[key], verifiedRefs)
		if (bad) return bad
	}
	return null
}

function formatValidationError(
	errors: ReadonlyArray<{ instanceLocation: string; error: string }>,
	fallback: string,
): Error {
	const first = errors[0]
	return new Error(first ? `${first.instanceLocation || '/'}: ${first.error}` : fallback)
}

/**
 * Validates a `responseSchema` for save-time acceptance:
 * structural limits (`responseSchemaProblem`), local JSON Pointer `$ref` resolution,
 * and workerd-safe compilation with `@cfworker/json-schema`.
 */
export function validateResponseSchema(
	raw: unknown,
): { ok: true; schema: ResponseJsonSchema } | { ok: false; error: string } {
	const problem = responseSchemaProblem(raw)
	if (problem) return { ok: false, error: problem }
	const schema = raw as ResponseJsonSchema

	const missingRef = findUnresolvedRef(schema, schema)
	if (missingRef) {
		return { ok: false, error: `Unresolved local $ref "${missingRef}".` }
	}

	try {
		const draft = draftFor(schema)
		const validator = new Validator(schema as Schema, draft, false)
		// Run a trivial probe so any lazily-compiled keyword/regex errors surface at save time.
		validator.validate(schema.type === 'array' ? [] : {})
		compiledValidatorCache.set(schema, { draft, validator })
	} catch (err) {
		return {
			ok: false,
			error: `Invalid JSON Schema: ${err instanceof Error ? err.message : String(err)}`,
		}
	}

	return { ok: true, schema }
}

/**
 * Validates a runtime value against a `responseSchema` using `@cfworker/json-schema`.
 */
export function validateStructuredValue(
	schema: ResponseJsonSchema,
	value: unknown,
): { valid: true } | { valid: false; error: string } {
	const validator = getCompiledValidator(schema, draftFor(schema))
	const result = validator.validate(value)
	if (result.valid) return { valid: true }
	const first = result.errors[0]
	return {
		valid: false,
		error: first
			? `${first.instanceLocation || '/'}: ${first.error}`
			: 'Output does not match schema',
	}
}

/**
 * Points `#/items` references at the root: each array element is validated on its own, so what the whole
 * schema calls `#/items` is the root of the element's schema.
 */
function rebaseItemRefs(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(rebaseItemRefs)
	if (typeof value !== 'object' || value === null) return value
	const record = value as Record<string, unknown>
	const out: Record<string, unknown> = {}
	for (const key in record) {
		if (!Object.hasOwn(record, key)) continue
		const entry = record[key]
		const rebased =
			key === '$ref' && typeof entry === 'string'
				? entry === '#/items'
					? '#'
					: entry.startsWith('#/items/')
						? `#${entry.slice(7)}`
						: entry
				: rebaseItemRefs(entry)
		// Assignment would trigger Object.prototype.__proto__ for a schema property with that name.
		if (key === '__proto__') {
			Object.defineProperty(out, key, {
				value: rebased,
				enumerable: true,
				writable: true,
				configurable: true,
			})
		} else {
			out[key] = rebased
		}
	}
	return out
}

/**
 * Builds an AI SDK `Output` spec for Think's `TurnConfig.output` from an agent's `responseSchema`.
 * Root `type: "object"` maps to `Output.object`; root `type: "array"` maps to `Output.array`.
 * Runtime validation runs via `@cfworker/json-schema` so invalid model output fails the turn
 * instead of being silently coerced.
 */
export function buildStructuredOutput(schema: ResponseJsonSchema) {
	const draft = draftFor(schema)
	if (schema.type === 'array') {
		let cached = compiledArrayElementCache.get(schema)
		if (!cached || cached.draft !== draft) {
			const rawItems = (schema.items ?? {}) as Record<string, unknown>
			const elementSchema = rebaseItemRefs({
				...rawItems,
				...(schema.$defs ? { $defs: schema.$defs } : {}),
				...(schema.definitions ? { definitions: schema.definitions } : {}),
			}) as ResponseJsonSchema
			cached = {
				draft,
				elementSchema,
				validator: new Validator(elementSchema as Schema, draft, false),
			}
			compiledArrayElementCache.set(schema, cached)
		}
		const { elementSchema, validator: elementValidator } = cached
		const minItems = typeof schema.minItems === 'number' ? schema.minItems : undefined
		const maxItems = typeof schema.maxItems === 'number' ? schema.maxItems : undefined
		return Output.array({
			name: 'agent_response',
			...(minItems !== undefined ? { minItems } : {}),
			...(maxItems !== undefined ? { maxItems } : {}),
			element: jsonSchema<unknown>(elementSchema as Parameters<typeof jsonSchema>[0], {
				validate: (value) => {
					const result = elementValidator.validate(value)
					if (result.valid) return { success: true, value }
					return {
						success: false,
						error: formatValidationError(
							result.errors,
							'Array element does not match response schema',
						),
					}
				},
			}),
		})
	}

	const validator = getCompiledValidator(schema, draft)
	return Output.object({
		name: 'agent_response',
		schema: jsonSchema<unknown>(schema as Parameters<typeof jsonSchema>[0], {
			validate: (value) => {
				const result = validator.validate(value)
				if (result.valid) return { success: true, value }
				return {
					success: false,
					error: formatValidationError(result.errors, 'Output does not match response schema'),
				}
			},
		}),
	})
}
