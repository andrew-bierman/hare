import type { Capability } from './capabilities'
import { type AgentDefinition, type AgentDefinitionInput, AgentDefinitionV1 } from './schema'

export type DeepPartial<T> = T extends readonly unknown[]
	? T
	: T extends object
		? { [K in keyof T]?: DeepPartial<T[K]> }
		: T

/** RFC 6901 pointer into a definition, e.g. `/voice/enabled`. */
export type JsonPointer = `/${string}`

/** The part of a template `resolve()` needs. The full `Template` type lives in `@hare/templates` (T0). */
export interface TemplateDefinition {
	id: string
	version: number
	requires: readonly Capability[]
	definition: DeepPartial<AgentDefinitionInput>
	locked: readonly JsonPointer[]
}

export class LockedOverrideError extends Error {
	constructor(readonly paths: JsonPointer[]) {
		super(`Locked by the template: ${paths.join(', ')}`)
		this.name = 'LockedOverrideError'
	}
}

type Json = Record<string, unknown>
const isPlainObject = (v: unknown): v is Json =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

/** Objects merge key by key; arrays and scalars in `override` replace; `undefined` leaves the base value. */
export function deepMerge(base: unknown, override: unknown): unknown {
	if (override === undefined) return base
	if (!isPlainObject(base) || !isPlainObject(override)) return override
	const out: Json = { ...base }
	for (const [key, value] of Object.entries(override)) out[key] = deepMerge(base[key], value)
	return out
}

function at(value: unknown, pointer: JsonPointer): unknown {
	let node = value
	for (const raw of pointer.slice(1).split('/')) {
		const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
		if (!isPlainObject(node) && !Array.isArray(node)) return undefined
		node = (node as Json)[key]
	}
	return node
}

function hasOwnKeys(obj: unknown): boolean {
	if (!isPlainObject(obj)) return obj !== undefined
	for (const _ in obj) return true
	return false
}

/**
 * Template ⊕ overrides, validated. Throws `LockedOverrideError` when an override changes a locked path
 * (sending the template's own value back is allowed), and a `ZodError` when the result doesn't parse.
 */
export function resolve(
	template: TemplateDefinition,
	overrides: DeepPartial<AgentDefinitionInput> = {},
): AgentDefinition {
	if (template.locked.length === 0) {
		return AgentDefinitionV1.parse(deepMerge(template.definition, overrides))
	}
	if (!hasOwnKeys(overrides)) {
		return AgentDefinitionV1.parse(template.definition)
	}
	const base = AgentDefinitionV1.parse(template.definition)
	const merged = AgentDefinitionV1.parse(deepMerge(template.definition, overrides))
	const changed = template.locked.filter((pointer) => {
		const before = at(base, pointer)
		const after = at(merged, pointer)
		return before !== after && JSON.stringify(before) !== JSON.stringify(after)
	})
	if (changed.length > 0) throw new LockedOverrideError(changed)
	return merged
}
