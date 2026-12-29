// Cloudflare-style OpenAPI discovery operation: lets MCP and HTTP callers search Hare's live
// OpenAPI spec by keyword, HTTP method, path prefix, or operationId and inspect parameters/schemas.
import * as z from 'zod'
import {
	clearOpenApiIndexCache,
	OPENAPI_HTTP_METHODS,
	openApiIndexOf,
	type OpenApiIndexEntry,
} from './openapi-search-index'
import { defineOperation, OperationError } from './operation'

const HTTP_METHODS = OPENAPI_HTTP_METHODS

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

function matchOf(entry: OpenApiIndexEntry, includeSchemas: boolean) {
	return {
		method: entry.method,
		path: entry.path,
		operationId: entry.operationId,
		summary: entry.summary,
		description: entry.description,
		parameters: entry.parameters.map((p) => ({
			name: p.name,
			in: p.in,
			required: p.required,
			schema: includeSchemas ? p.schema : null,
		})),
		requestBodySchema: includeSchemas ? entry.requestBodySchema : null,
		responseSchema: includeSchemas ? entry.responseSchema : null,
	}
}

/**
 * Searches an OpenAPI document by keyword, method and path prefix.
 *
 * The document's references are resolved once per document (see `openapi-search-index`), so a
 * repeated search only scores text instead of rebuilding the whole document.
 */
export function searchOpenApiDocument(
	spec: Record<string, unknown>,
	input: SearchOpenApiQuery,
): SearchOpenApiOutput {
	const entries = openApiIndexOf(spec)
	const tokens = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
	const methodFilter = input.method?.toUpperCase()
	const pathPrefix = input.pathPrefix?.trim()
	const includeSchemas = input.includeSchemas ?? false
	const limit = input.limit ?? 20

	const scored: Array<{ score: number; match: ReturnType<typeof matchOf> }> = []

	for (const entry of entries) {
		if (pathPrefix && !entry.path.startsWith(pathPrefix)) continue
		if (methodFilter && entry.method !== methodFilter) continue

		let score = 1
		if (tokens.length > 0) {
			if (!tokens.every((t) => entry.haystack.includes(t))) continue

			score = 0
			for (const t of tokens) {
				if (entry.operationIdLower?.includes(t)) score += 10
				if (entry.pathLower.includes(t)) score += 8
				if (entry.primary.includes(t)) score += 4
				else score += 1
			}
		}

		scored.push({ score, match: matchOf(entry, includeSchemas) })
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

export { clearOpenApiIndexCache, openApiIndexOf }
