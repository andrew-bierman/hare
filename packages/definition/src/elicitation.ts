// MCP elicitation (`elicitation/create`): the prompt an MCP server asks hare to show a member, and
// the member's answer. Both ends are untrusted, so the request is narrowed here before it reaches a
// client and the answer is checked against it before it reaches the server.
import { z } from 'zod'
import type { McpElicitationMode } from './schema'

/** How long a prompt waits for an answer before it is cancelled. */
export const ELICITATION_TIMEOUT_MS = 5 * 60_000
/** Connect query parameter a client sends to say it can show prompts; also the connection tag. */
export const ELICITATION_CLIENT_PARAM = 'hare_elicitation'
/** Frame type carrying every prompt still waiting for an answer. */
export const ELICITATION_FRAME = 'hare_elicitations'
export const ELICITATION_ACTIONS = ['accept', 'decline', 'cancel'] as const
export type ElicitationAction = (typeof ELICITATION_ACTIONS)[number]

export type ElicitationValue = string | number | boolean | string[]
export type ElicitationContent = Record<string, ElicitationValue>

const MAX_FIELDS = 20
const MAX_OPTIONS = 100
const MAX_TEXT = 4_000
const TEXT_FORMATS = ['email', 'uri', 'date', 'date-time'] as const

interface FieldBase {
	key: string
	label: string
	description?: string
	required: boolean
}

export interface ElicitationOption {
	value: string
	label: string
}

export type ElicitationField = FieldBase &
	(
		| {
				type: 'text'
				format?: (typeof TEXT_FORMATS)[number]
				minLength?: number
				maxLength?: number
				default?: string
		  }
		| { type: 'number' | 'integer'; minimum?: number; maximum?: number; default?: number }
		| { type: 'boolean'; default?: boolean }
		| { type: 'select'; options: ElicitationOption[]; default?: string }
		| {
				type: 'multiselect'
				options: ElicitationOption[]
				minItems?: number
				maxItems?: number
				default?: string[]
		  }
	)

export type ElicitationRequest =
	| { mode: 'form'; message: string; fields: ElicitationField[] }
	| { mode: 'url'; message: string; url: string }

/** A request waiting in a member's thread. */
export type ElicitationPrompt = ElicitationRequest & {
	id: string
	server: string
	expiresAt: number
}

/** Whether a server set to `mode` may send a prompt of this kind. */
export function elicitationAllows(mode: McpElicitationMode, kind: 'form' | 'url') {
	return mode === 'all' || mode === kind
}

/** The client capability advertised to a server, or undefined when it may not prompt. */
export function elicitationCapability(mode: McpElicitationMode) {
	if (mode === 'off') return undefined
	return {
		...(elicitationAllows(mode, 'form') && { form: {} }),
		...(elicitationAllows(mode, 'url') && { url: {} }),
	}
}

const Text = z.string().max(MAX_TEXT)
const Titled = z
	.array(z.object({ const: Text, title: Text }))
	.min(1)
	.max(MAX_OPTIONS)
const Plain = z.array(Text).min(1).max(MAX_OPTIONS)
const described = { title: Text.optional(), description: Text.optional() }
const Items = z.union([
	z.object({ type: z.literal('string').optional(), enum: Plain }),
	z.object({ anyOf: Titled }),
	z.object({ oneOf: Titled }),
])
// Order matters: the enum shapes are strings too, so they are tried before free text.
const Property = z.union([
	z.object({
		...described,
		type: z.literal('string'),
		enum: Plain,
		enumNames: z.array(Text).optional(),
		default: Text.optional(),
	}),
	z.object({ ...described, type: z.literal('string'), oneOf: Titled, default: Text.optional() }),
	z.object({
		...described,
		type: z.literal('string'),
		format: z.enum(TEXT_FORMATS).optional(),
		minLength: z.number().int().min(0).optional(),
		maxLength: z.number().int().min(0).optional(),
		default: Text.optional(),
	}),
	z.object({
		...described,
		type: z.enum(['number', 'integer']),
		minimum: z.number().optional(),
		maximum: z.number().optional(),
		default: z.number().optional(),
	}),
	z.object({ ...described, type: z.literal('boolean'), default: z.boolean().optional() }),
	z.object({
		...described,
		type: z.literal('array'),
		items: Items,
		minItems: z.number().int().min(0).optional(),
		maxItems: z.number().int().min(0).optional(),
		default: z.array(Text).optional(),
	}),
])

const Params = z.union([
	z.object({ mode: z.literal('url'), message: Text, url: z.url({ protocol: /^https$/ }) }),
	z.object({
		mode: z.literal('form').optional(),
		message: Text,
		requestedSchema: z.object({
			type: z.literal('object'),
			properties: z.record(z.string(), Property),
			required: z.array(z.string()).optional(),
		}),
	}),
])

const titled = (options: z.infer<typeof Titled>) =>
	options.map((o) => ({ value: o.const, label: o.title }))
const plain = (values: string[], names?: string[]) =>
	values.map((value, i) => ({ value, label: names?.[i] ?? value }))

function field(
	key: string,
	property: z.infer<typeof Property>,
	required: boolean,
): ElicitationField {
	const base = {
		key,
		label: property.title ?? key,
		required,
		...(property.description && { description: property.description }),
	}
	if (property.type === 'array') {
		const { items } = property
		return {
			...base,
			type: 'multiselect',
			options:
				'enum' in items ? plain(items.enum) : titled('anyOf' in items ? items.anyOf : items.oneOf),
			minItems: property.minItems,
			maxItems: property.maxItems,
			default: property.default,
		}
	}
	if (property.type === 'boolean') return { ...base, type: 'boolean', default: property.default }
	if (property.type !== 'string') {
		const { type, minimum, maximum } = property
		return { ...base, type, minimum, maximum, default: property.default }
	}
	if ('enum' in property) {
		return {
			...base,
			type: 'select',
			options: plain(property.enum, property.enumNames),
			default: property.default,
		}
	}
	if ('oneOf' in property) {
		return { ...base, type: 'select', options: titled(property.oneOf), default: property.default }
	}
	const { format, minLength, maxLength } = property
	return { ...base, type: 'text', format, minLength, maxLength, default: property.default }
}

/** The request's params as hare shows them; null when hare can't show them (not https, nested, huge). */
export function parseElicitation(params: unknown): ElicitationRequest | null {
	// Read before parsing, which drops `__proto__`. A key like `constructor` would read as answered.
	const raw = (params as { requestedSchema?: { properties?: object } } | null | undefined)
		?.requestedSchema?.properties
	if (raw) {
		for (const key in raw) {
			if (Object.hasOwn(raw, key) && Object.hasOwn(Object.prototype, key)) return null
		}
	}
	const parsed = Params.safeParse(params)
	if (!parsed.success) return null
	const data = parsed.data
	if (data.mode === 'url') return { mode: 'url', message: data.message, url: data.url }
	const { properties, required = [] } = data.requestedSchema
	const entries = Object.entries(properties)
	if (entries.length > MAX_FIELDS) return null
	const requiredSet = required.length > 3 ? new Set(required) : null
	return {
		mode: 'form',
		message: data.message,
		fields: entries.map(([key, property]) =>
			withFittingDefault(
				field(key, property, requiredSet ? requiredSet.has(key) : required.includes(key)),
			),
		),
	}
}

const FORMAT_CHECKS = {
	email: z.email(),
	uri: z.url(),
	date: z.iso.date(),
	'date-time': z.iso.datetime({ offset: true }),
}

const BOOLEAN_SCHEMA = z.boolean()
const NUMBER_SCHEMA = z.number()
const INTEGER_SCHEMA = z.number().int()
const DEFAULT_TEXT_SCHEMA = z.string().max(MAX_TEXT)

function valueSchema(item: ElicitationField): z.ZodType<ElicitationValue> {
	if (item.type === 'boolean') return BOOLEAN_SCHEMA
	if (item.type === 'select') return z.enum(item.options.map((o) => o.value))
	if (item.type === 'multiselect') {
		let schema = z.array(z.enum(item.options.map((o) => o.value)))
		if (item.minItems !== undefined) schema = schema.min(item.minItems)
		if (item.maxItems !== undefined) schema = schema.max(item.maxItems)
		return schema
	}
	if (item.type !== 'text') {
		let schema = item.type === 'integer' ? INTEGER_SCHEMA : NUMBER_SCHEMA
		if (item.minimum !== undefined) schema = schema.min(item.minimum)
		if (item.maximum !== undefined) schema = schema.max(item.maximum)
		return schema
	}
	const maxLen = Math.min(item.maxLength ?? MAX_TEXT, MAX_TEXT)
	let schema = maxLen === MAX_TEXT ? DEFAULT_TEXT_SCHEMA : z.string().max(maxLen)
	if (item.minLength !== undefined) schema = schema.min(item.minLength)
	const format = item.format
	return format
		? schema.refine((v) => FORMAT_CHECKS[format].safeParse(v).success, `Not a valid ${format}`)
		: schema
}

/** Drops a default its own field would refuse: no control could show it, or remove it. */
function withFittingDefault(item: ElicitationField): ElicitationField {
	if (item.default === undefined || valueSchema(item).safeParse(item.default).success) return item
	return { ...item, default: undefined }
}

/** A form answer checked against the fields asked for; unknown keys are refused. */
export function elicitationContent(
	fields: ElicitationField[],
	values: unknown,
): { ok: true; content: ElicitationContent } | { ok: false; problem: string } {
	const shape = Object.create(null) as Record<string, z.ZodTypeAny>
	for (const item of fields) {
		const schema = valueSchema(item)
		shape[item.key] = item.required ? schema : schema.optional()
	}
	const parsed = z.strictObject(shape).safeParse(values ?? {})
	if (parsed.success) return { ok: true, content: parsed.data as ElicitationContent }
	const [issue] = parsed.error.issues
	const label = fields.find((item) => item.key === issue?.path[0])?.label
	return {
		ok: false,
		problem: `${label ? `${label}: ` : ''}${issue?.message ?? 'Invalid answer'}`,
	}
}
