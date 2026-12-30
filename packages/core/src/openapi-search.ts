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
const WHITESPACE_RE = /\s+/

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
		parameters:
			entry.parameters.length === 0
				? []
				: entry.parameters.map((p) => ({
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
	const rawQuery = input.query?.trim()
	const tokens = rawQuery ? rawQuery.toLowerCase().split(WHITESPACE_RE) : []
	const methodFilter = input.method?.toUpperCase()
	const pathPrefix = input.pathPrefix?.trim()
	const includeSchemas = input.includeSchemas ?? false
	const limit = input.limit ?? 20

	const scored: Array<{ score: number; entry: OpenApiIndexEntry }> = []

	for (const entry of entries) {
		if (pathPrefix && !entry.path.startsWith(pathPrefix)) continue
		if (methodFilter && entry.method !== methodFilter) continue

		let score = 1
		if (tokens.length > 0) {
			score = 0
			let matched = true
			for (const t of tokens) {
				if (entry.primary.includes(t)) {
					score += 4
					if (entry.operationIdLower?.includes(t)) score += 10
					if (entry.pathLower.includes(t)) score += 8
				} else if (entry.haystack.includes(t)) {
					score += 1
				} else {
					matched = false
					break
				}
			}
			if (!matched) continue
		}

		scored.push({ score, entry })
	}

	scored.sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path))

	const take = Math.min(limit, scored.length)
	const endpoints: Array<ReturnType<typeof matchOf>> = []
	for (let i = 0; i < take; i++) {
		const item = scored[i]
		if (item) endpoints.push(matchOf(item.entry, includeSchemas))
	}

	return {
		totalMatches: scored.length,
		endpoints,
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
