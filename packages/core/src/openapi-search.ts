// Cloudflare-style OpenAPI discovery operation: lets MCP and HTTP callers search Hare's live
// OpenAPI spec by keyword, HTTP method, path prefix, or operationId and inspect parameters/schemas.
import * as z from 'zod'
import { defineOperation, OperationError } from './operation'

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

export const SearchOpenApiQuery = z.object({
	query: z
		.string()
		.trim()
		.max(200)
		.optional()
		.describe(
			'Keyword or phrase to match against path, method, operationId, summary, description, parameters, or schema fields',
		),
	method: z.enum(HTTP_METHODS).optional().describe('Optional HTTP method filter'),
	pathPrefix: z
		.string()
		.trim()
		.max(200)
		.optional()
		.describe('Optional path prefix filter (e.g. /api/v1/orgs)'),
	includeSchemas: z
		.boolean()
		.optional()
		.default(false)
		.describe('Include resolved JSON schemas for parameters, requestBody, and 2xx responses'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.optional()
		.default(20)
		.describe('Maximum number of matching endpoints to return (default 20, max 50)'),
})
export type SearchOpenApiQuery = z.infer<typeof SearchOpenApiQuery>

export const OpenApiParameterSchema = z.object({
	name: z.string(),
	in: z.string(),
	required: z.boolean(),
	schema: z.unknown().nullable(),
})

export const OpenApiEndpointMatchSchema = z.object({
	method: z.string(),
	path: z.string(),
	operationId: z.string().nullable(),
	summary: z.string().nullable(),
	description: z.string().nullable(),
	parameters: z.array(OpenApiParameterSchema),
	requestBodySchema: z.unknown().nullable(),
	responseSchema: z.unknown().nullable(),
})

export const SearchOpenApiOutput = z.object({
	totalMatches: z.number().int(),
	endpoints: z.array(OpenApiEndpointMatchSchema),
})
export type SearchOpenApiOutput = z.infer<typeof SearchOpenApiOutput>

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveRef(node: unknown, spec: JsonRecord, visited: Set<string> = new Set()): unknown {
	if (!isRecord(node)) {
		if (Array.isArray(node)) return node.map((item) => resolveRef(item, spec, visited))
		return node
	}

	const ref = typeof node.$ref === 'string' ? node.$ref : null
	if (ref && ref.startsWith('#/') && !visited.has(ref)) {
		const parts = ref
			.slice(2)
			.split('/')
			.map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'))
		let current: unknown = spec
		for (const part of parts) {
			if (!isRecord(current) || !(part in current)) {
				current = undefined
				break
			}
			current = current[part]
		}
		if (current !== undefined) {
			const nextVisited = new Set(visited)
			nextVisited.add(ref)
			return resolveRef(current, spec, nextVisited)
		}
	}

	const out: JsonRecord = {}
	for (const [k, v] of Object.entries(node)) {
		out[k] = resolveRef(v, spec, visited)
	}
	return out
}

function collectSchemaTerms(node: unknown, out: string[], depth = 0): void {
	if (depth > 5 || !node) return
	if (Array.isArray(node)) {
		for (const item of node) collectSchemaTerms(item, out, depth + 1)
		return
	}
	if (!isRecord(node)) return

	if (typeof node.description === 'string') out.push(node.description)
	if (typeof node.title === 'string') out.push(node.title)
	if (isRecord(node.properties)) {
		for (const [propName, propSchema] of Object.entries(node.properties)) {
			out.push(propName)
			collectSchemaTerms(propSchema, out, depth + 1)
		}
	}
	if (node.items) collectSchemaTerms(node.items, out, depth + 1)
	if (Array.isArray(node.anyOf)) collectSchemaTerms(node.anyOf, out, depth + 1)
	if (Array.isArray(node.oneOf)) collectSchemaTerms(node.oneOf, out, depth + 1)
	if (Array.isArray(node.allOf)) collectSchemaTerms(node.allOf, out, depth + 1)
}

function extractRequestBodySchema(operation: JsonRecord, spec: JsonRecord): unknown | null {
	if (!isRecord(operation.requestBody) || !isRecord(operation.requestBody.content)) return null
	const jsonMedia =
		operation.requestBody.content['application/json'] ??
		Object.values(operation.requestBody.content)[0]
	if (!isRecord(jsonMedia) || jsonMedia.schema === undefined) return null
	return resolveRef(jsonMedia.schema, spec)
}

function extractResponseSchema(operation: JsonRecord, spec: JsonRecord): unknown | null {
	if (!isRecord(operation.responses)) return null
	const responseEntry =
		operation.responses['200'] ??
		operation.responses['201'] ??
		Object.entries(operation.responses).find(([status]) => status.startsWith('2'))?.[1]
	if (!isRecord(responseEntry) || !isRecord(responseEntry.content)) return null
	const jsonMedia =
		responseEntry.content['application/json'] ?? Object.values(responseEntry.content)[0]
	if (!isRecord(jsonMedia) || jsonMedia.schema === undefined) return null
	return resolveRef(jsonMedia.schema, spec)
}

export function searchOpenApiDocument(
	spec: JsonRecord,
	input: SearchOpenApiQuery,
): SearchOpenApiOutput {
	const paths = isRecord(spec.paths) ? spec.paths : {}
	const tokens = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
	const methodFilter = input.method?.toUpperCase()
	const pathPrefix = input.pathPrefix?.trim()
	const includeSchemas = input.includeSchemas ?? false
	const limit = input.limit ?? 20

	const scored: Array<{
		score: number
		match: z.infer<typeof OpenApiEndpointMatchSchema>
	}> = []

	for (const [path, rawPathItem] of Object.entries(paths)) {
		if (pathPrefix && !path.startsWith(pathPrefix)) continue
		if (!isRecord(rawPathItem)) continue

		for (const rawMethod of HTTP_METHODS) {
			const op = rawPathItem[rawMethod.toLowerCase()]
			if (!isRecord(op)) continue
			if (methodFilter && rawMethod !== methodFilter) continue

			const operationId = typeof op.operationId === 'string' ? op.operationId : null
			const summary = typeof op.summary === 'string' ? op.summary : null
			const description = typeof op.description === 'string' ? op.description : null

			const rawParams = Array.isArray(op.parameters) ? op.parameters : []
			const parameters = rawParams
				.map((p) => resolveRef(p, spec))
				.filter(isRecord)
				.map((p) => ({
					name: typeof p.name === 'string' ? p.name : '',
					in: typeof p.in === 'string' ? p.in : 'query',
					required: Boolean(p.required),
					schema: includeSchemas ? (p.schema ?? null) : null,
				}))
				.filter((p) => p.name.length > 0)

			const requestBodySchema = extractRequestBodySchema(op, spec)
			const responseSchema = extractResponseSchema(op, spec)

			let score = 1
			if (tokens.length > 0) {
				const schemaTerms: string[] = []
				collectSchemaTerms(requestBodySchema, schemaTerms)
				collectSchemaTerms(responseSchema, schemaTerms)
				for (const p of parameters) schemaTerms.push(p.name)

				const primary = [rawMethod, path, operationId ?? '', summary ?? '', description ?? '']
					.join(' ')
					.toLowerCase()
				const full = `${primary} ${schemaTerms.join(' ').toLowerCase()}`

				if (!tokens.every((t) => full.includes(t))) continue

				score = 0
				for (const t of tokens) {
					if (operationId?.toLowerCase().includes(t)) score += 10
					if (path.toLowerCase().includes(t)) score += 8
					if (primary.includes(t)) score += 4
					else score += 1
				}
			}

			scored.push({
				score,
				match: {
					method: rawMethod,
					path,
					operationId,
					summary,
					description,
					parameters,
					requestBodySchema: includeSchemas ? requestBodySchema : null,
					responseSchema: includeSchemas ? responseSchema : null,
				},
			})
		}
	}

	scored.sort((a, b) => b.score - a.score || a.match.path.localeCompare(b.match.path))

	return {
		totalMatches: scored.length,
		endpoints: scored.slice(0, limit).map((s) => s.match),
	}
}

export const searchOpenApiOp = defineOperation({
	name: 'searchOpenApi',
	summary:
		"Search Hare's REST API OpenAPI specification by keyword, path, method, or operationId to inspect endpoints, parameters, and schemas",
	permission: { kind: 'public' },
	mutates: false,
	http: { method: 'GET', path: '/openapi/search' },
	input: SearchOpenApiQuery,
	output: SearchOpenApiOutput,
	run: async (ctx, input) => {
		if (!ctx.getOpenApiSpec) {
			throw new OperationError('BAD_REQUEST', 'OpenAPI specification is not available.')
		}
		const spec = await ctx.getOpenApiSpec()
		return searchOpenApiDocument(spec, input)
	},
})
