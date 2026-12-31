import { type FlagValues, parseFlags } from './args'
import { usageError } from './errors'
import type { Operation } from './session'

/** The part of JSON Schema the operations use. */
interface JsonSchema {
	type?: string | string[]
	enum?: unknown[]
	const?: unknown
	items?: JsonSchema
	anyOf?: JsonSchema[]
	oneOf?: JsonSchema[]
	properties?: Record<string, JsonSchema>
	required?: string[]
	description?: string
	default?: unknown
}

type Kind = 'string' | 'number' | 'boolean' | 'array' | 'json'

export interface Field {
	name: string
	flag: string
	kind: Kind
	itemKind: Kind
	nullable: boolean
	required: boolean
	description: string
	/** What the value looks like, for help. */
	hint: string
}

/** Flags of `hare call` itself. A field with one of these names is set through `--args`. */
const OWN_FLAGS = {
	args: { type: 'string' },
	org: { type: 'string' },
	yes: { type: 'boolean', short: 'y' },
} as const
const RESERVED = new Set([...Object.keys(OWN_FLAGS), 'server', 'json', 'help'])
const CAMEL_TO_KEBAB_RE = /([a-z0-9])([A-Z])/g

export const flagName = (field: string) => field.replace(CAMEL_TO_KEBAB_RE, '$1-$2').toLowerCase()

const typesOf = ({ type }: JsonSchema) => (Array.isArray(type) ? type : type ? [type] : [])

function kindOf(schema: JsonSchema): Kind {
	const options = (schema.anyOf ?? schema.oneOf ?? []).filter((s) => !typesOf(s).includes('null'))
	if (options.length > 0) {
		const kinds = new Set(options.map(kindOf))
		return kinds.size === 1 ? [...kinds][0] : 'json'
	}
	const types = new Set(typesOf(schema).filter((type) => type !== 'null'))
	if (types.size === 1) {
		const [type] = types
		if (type === 'integer') return 'number'
		if (type === 'string' || type === 'number' || type === 'boolean' || type === 'array')
			return type
		return 'json'
	}
	const values = schema.enum ?? ('const' in schema ? [schema.const] : [])
	return values.length > 0 && values.every((value) => typeof value === 'string') ? 'string' : 'json'
}

function hintOf(schema: JsonSchema, kind: Kind): string {
	if (schema.enum) return schema.enum.join('|')
	if (kind === 'array') return `${hintOf(schema.items ?? {}, kindOf(schema.items ?? {}))}…`
	return kind
}

export function operationFields(operation: Pick<Operation, 'inputSchema'>): Field[] {
	const schema = operation.inputSchema as JsonSchema
	const required = new Set(schema.required)
	return Object.entries(schema.properties ?? {}).map(([name, property]) => {
		const kind = kindOf(property)
		return {
			name,
			flag: flagName(name),
			kind,
			itemKind: kindOf(property.items ?? {}),
			nullable: [property, ...(property.anyOf ?? []), ...(property.oneOf ?? [])].some((s) =>
				typesOf(s).includes('null'),
			),
			required: required.has(name),
			description: property.description ?? '',
			hint: hintOf(property, kind),
		}
	})
}

function parseJson(text: string, label: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		throw usageError(`${label} takes JSON.`)
	}
}

function coerce(options: { text: string; kind: Kind; nullable: boolean; label: string }): unknown {
	const { text, kind, nullable, label } = options
	if (kind === 'string') return text
	if (nullable && text === 'null') return null
	if (kind === 'number') {
		const number = Number(text)
		if (text.trim() === '' || !Number.isFinite(number)) throw usageError(`${label} takes a number.`)
		return number
	}
	return parseJson(text, label)
}

function fieldValue(field: Field, raw: FlagValues[string]): unknown {
	const label = `--${field.flag}`
	if (typeof raw === 'boolean') return raw
	const { kind, nullable, itemKind } = field
	if (kind !== 'array') return coerce({ text: String(raw), kind, nullable, label })
	const values = (Array.isArray(raw) ? raw : [raw]).map(String)
	const [first] = values
	if (values.length === 1 && nullable && first === 'null') return null
	// One JSON list, or the flag repeated once per item.
	if (values.length === 1 && first.trimStart().startsWith('[')) return parseJson(first, label)
	return values.map((text) => coerce({ text, kind: itemKind, nullable: false, label }))
}

/** Accepts a field's own name (`--agentId`) and an explicit boolean (`--paused=false`) as well. */
function normalize(argv: readonly string[], fields: readonly Field[]) {
	const byName = new Map<string, Field>()
	for (const field of fields) {
		byName.set(field.name, field)
		byName.set(field.flag, field)
	}
	const end = argv.indexOf('--')
	const out = new Array<string>(argv.length)
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index]
		if (!arg.startsWith('--') || arg === '--' || (end !== -1 && index > end)) {
			out[index] = arg
			continue
		}
		const eq = arg.indexOf('=')
		const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
		const value = eq === -1 ? undefined : arg.slice(eq + 1)
		const field = name ? byName.get(name) : undefined
		if (!field || RESERVED.has(field.flag)) {
			out[index] = arg
			continue
		}
		if (field.kind === 'boolean' && (value === 'true' || value === 'false')) {
			out[index] = value === 'true' ? `--${field.flag}` : `--no-${field.flag}`
		} else {
			out[index] = value === undefined ? `--${field.flag}` : `--${field.flag}=${value}`
		}
	}
	return out
}

/** Reads one operation's input from flags, on top of the object given by `--args`. */
export function parseOperationArgs(
	operation: Operation,
	argv: readonly string[],
	precomputedFields?: readonly Field[],
) {
	const fields = precomputedFields ?? operationFields(operation)
	const settable: Field[] = []
	const optionDefs: Record<string, { type: 'boolean' } | { type: 'string'; multiple: boolean }> = {}
	for (const field of fields) {
		if (RESERVED.has(field.flag)) continue
		settable.push(field)
		optionDefs[field.flag] =
			field.kind === 'boolean'
				? { type: 'boolean' }
				: { type: 'string', multiple: field.kind === 'array' }
	}
	const { values, positionals } = parseFlags(normalize(argv, settable), {
		...optionDefs,
		...OWN_FLAGS,
	})
	if (positionals.length > 0) {
		throw usageError(
			`Unexpected "${positionals[0]}".`,
			`See \`hare call ${operation.name} --help\`.`,
		)
	}
	const flags = values as FlagValues
	const input: Record<string, unknown> = {}
	for (const field of settable) {
		const raw = flags[field.flag]
		if (raw !== undefined) input[field.name] = fieldValue(field, raw)
	}
	return {
		own: {
			args: flags.args as string | undefined,
			org: flags.org as string | undefined,
			yes: flags.yes === true,
			help: flags.help === true,
			json: flags.json === true,
		},
		input,
	}
}

/** The object `--args` holds. */
export function parseArgsObject(text: string): Record<string, unknown> {
	const value = parseJson(text, '--args')
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw usageError('--args takes a JSON object.')
	}
	return value as Record<string, unknown>
}

export function requireFields(
	operation: Operation,
	input: Record<string, unknown>,
	precomputedFields?: readonly Field[],
) {
	const fields = precomputedFields ?? operationFields(operation)
	const missing: string[] = []
	for (const field of fields) {
		if (field.required && input[field.name] === undefined) missing.push(`--${field.flag}`)
	}
	if (missing.length === 0) return
	throw usageError(
		`${operation.name} needs ${missing.join(', ')}.`,
		`See \`hare call ${operation.name} --help\`.`,
	)
}
