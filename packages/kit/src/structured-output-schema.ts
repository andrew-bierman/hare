// Browser-safe responseSchema structural rules, model support check, and turn classification.
// Zero Workers/Node/AI SDK dependencies so @hare/definition and hare-web's client bundle can import this.

export type ResponseJsonSchema = Record<string, unknown>

export const MAX_RESPONSE_SCHEMA_BYTES = 16_384
export const MAX_RESPONSE_SCHEMA_DEPTH = 8
export const MAX_RESPONSE_SCHEMA_NODES = 128
export const MAX_RESPONSE_SCHEMA_PATTERN_LENGTH = 256
export const API_CHANNEL = 'api' as const

const FORBIDDEN_REF_KEYS = new Set(['$dynamicRef', '$recursiveRef'])
const encoder = new TextEncoder()

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Returns a human-readable problem string if `raw` violates Hare's responseSchema constraints,
 * or `null` when structurally valid. Deep compilation/reference checking runs via
 * `validateResponseSchema()` in `@hare/kit`.
 */
export function responseSchemaProblem(raw: unknown): string | null {
	if (!isPlainObject(raw)) {
		return 'Response schema must be a JSON Schema object.'
	}
	let serialized: string
	try {
		serialized = JSON.stringify(raw)
	} catch {
		return 'Response schema must be JSON-serializable.'
	}
	if (encoder.encode(serialized).byteLength > MAX_RESPONSE_SCHEMA_BYTES) {
		return `Response schema exceeds the ${MAX_RESPONSE_SCHEMA_BYTES}-byte limit.`
	}
	const rootType = raw.type
	if (rootType !== 'object' && rootType !== 'array') {
		return 'Root "type" must be "object" or "array".'
	}
	if (rootType === 'array' && !isPlainObject(raw.items)) {
		return 'Array response schemas must define an "items" JSON Schema object.'
	}

	let nodeCount = 0
	const visit = (value: unknown, depth: number, path: string): string | null => {
		if (depth > MAX_RESPONSE_SCHEMA_DEPTH) {
			return `${path}: exceeds maximum nesting depth of ${MAX_RESPONSE_SCHEMA_DEPTH}.`
		}
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) {
				const err = visit(value[i], depth, `${path}[${i}]`)
				if (err) return err
			}
			return null
		}
		if (!isPlainObject(value)) return null

		nodeCount += 1
		if (nodeCount > MAX_RESPONSE_SCHEMA_NODES) {
			return `Response schema exceeds the ${MAX_RESPONSE_SCHEMA_NODES}-node limit.`
		}
		for (const [key, entry] of Object.entries(value)) {
			if (FORBIDDEN_REF_KEYS.has(key)) {
				return `${path}.${key}: dynamic/recursive refs are not allowed.`
			}
			if (key === '$ref') {
				if (typeof entry !== 'string' || !entry.startsWith('#')) {
					return `${path}.$ref: only local "#..." references are allowed.`
				}
			}
			if (key === 'pattern' && typeof entry === 'string') {
				if (entry.length > MAX_RESPONSE_SCHEMA_PATTERN_LENGTH) {
					return `${path}.pattern: exceeds maximum length of ${MAX_RESPONSE_SCHEMA_PATTERN_LENGTH} characters.`
				}
			}
			const err = visit(entry, depth + 1, `${path}.${key}`)
			if (err) return err
		}
		return null
	}

	return visit(raw, 0, '$')
}

export { supportsStructuredOutput } from './catalog'

/**
 * Classifies whether a turn should enforce `responseSchema` per the audit turn matrix:
 * - Interactive web/native chat (`ws-chat`, default channel) -> false
 * - Voice call turn (`channel === voiceChannel`) -> false
 * - API run (`channel === 'api'`) -> true
 * - Scheduled reminder/cron (`trigger === 'scheduled'`) -> true
 * - Inbound webhook event (`trigger === 'submission'`) -> true
 * - Sub-agent delegation (`trigger === 'agent-tool'`) -> true
 */
export function isNonChatTurn(input: {
	trigger?: string
	channel?: string
	voiceChannel?: string
}): boolean {
	if (input.voiceChannel && input.channel === input.voiceChannel) return false
	if (input.channel === API_CHANNEL) return true
	return (
		input.trigger === 'scheduled' ||
		input.trigger === 'submission' ||
		input.trigger === 'agent-tool'
	)
}
