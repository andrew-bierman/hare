// The OpenAPI search resolves a document's references once and reuses them, so these tests pin
// the search results to the un-indexed behaviour and prove the references are resolved only once.
import { describe, expect, it } from 'vitest'
import {
	clearOpenApiIndexCache,
	getHareOpenApiSpec,
	openApiIndexOf,
	searchOpenApiDocument,
	SearchOpenApiQuery,
} from '../src'

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The search as it was before the index existed: the reference the indexed search must match. */
function legacySearch(spec: JsonRecord, input: SearchOpenApiQuery) {
	const paths = isRecord(spec.paths) ? spec.paths : {}
	const tokens = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
	const methodFilter = input.method?.toUpperCase()
	const pathPrefix = input.pathPrefix?.trim()
	const includeSchemas = input.includeSchemas ?? false
	const limit = input.limit ?? 20

	const resolveRef = (node: unknown, visited: Set<string> = new Set()): unknown => {
		if (!isRecord(node)) {
			if (Array.isArray(node)) return node.map((item) => resolveRef(item, visited))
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
				return resolveRef(current, nextVisited)
			}
		}
		const out: JsonRecord = {}
		for (const [k, v] of Object.entries(node)) out[k] = resolveRef(v, visited)
		return out
	}

	const collectSchemaTerms = (node: unknown, out: string[], depth = 0): void => {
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

	const requestBodyOf = (operation: JsonRecord): unknown => {
		if (!isRecord(operation.requestBody) || !isRecord(operation.requestBody.content)) return null
		const jsonMedia =
			operation.requestBody.content['application/json'] ??
			Object.values(operation.requestBody.content)[0]
		if (!isRecord(jsonMedia) || jsonMedia.schema === undefined) return null
		return resolveRef(jsonMedia.schema)
	}

	const responseOf = (operation: JsonRecord): unknown => {
		if (!isRecord(operation.responses)) return null
		const responseEntry =
			operation.responses['200'] ??
			operation.responses['201'] ??
			Object.entries(operation.responses).find(([status]) => status.startsWith('2'))?.[1]
		if (!isRecord(responseEntry) || !isRecord(responseEntry.content)) return null
		const jsonMedia =
			responseEntry.content['application/json'] ?? Object.values(responseEntry.content)[0]
		if (!isRecord(jsonMedia) || jsonMedia.schema === undefined) return null
		return resolveRef(jsonMedia.schema)
	}

	const scored: Array<{ score: number; match: unknown }> = []
	for (const [path, rawPathItem] of Object.entries(paths)) {
		if (pathPrefix && !path.startsWith(pathPrefix)) continue
		if (!isRecord(rawPathItem)) continue
		for (const rawMethod of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
			const op = rawPathItem[rawMethod.toLowerCase()]
			if (!isRecord(op)) continue
			if (methodFilter && rawMethod !== methodFilter) continue

			const operationId = typeof op.operationId === 'string' ? op.operationId : null
			const summary = typeof op.summary === 'string' ? op.summary : null
			const description = typeof op.description === 'string' ? op.description : null

			const rawParams = Array.isArray(op.parameters) ? op.parameters : []
			const parameters = rawParams
				.map((p) => resolveRef(p))
				.filter(isRecord)
				.map((p) => ({
					name: typeof p.name === 'string' ? p.name : '',
					in: typeof p.in === 'string' ? p.in : 'query',
					required: Boolean(p.required),
					schema: includeSchemas ? (p.schema ?? null) : null,
				}))
				.filter((p) => p.name.length > 0)

			const requestBodySchema = requestBodyOf(op)
			const responseSchema = responseOf(op)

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

	scored.sort((a, b) => {
		const pathOf = (match: unknown) => (match as { path: string }).path
		return b.score - a.score || pathOf(a.match).localeCompare(pathOf(b.match))
	})

	return {
		totalMatches: scored.length,
		endpoints: scored.slice(0, limit).map((s) => s.match),
	}
}

const queries = [
	{},
	{ query: 'provider' },
	{ query: 'agent settings' },
	{ query: 'usage' },
	{ query: 'PROVIDER' },
	{ query: 'push subscription' },
	{ query: 'byok', method: 'POST' as const },
	{ query: 'members', method: 'GET' as const },
	{ pathPrefix: '/api/v1/orgs' },
	{ pathPrefix: '/api/v1/orgs', limit: 3 },
	{ query: 'organization', pathPrefix: '/api/v1/orgs', includeSchemas: true },
	{ query: 'nothing-matches-this-term' },
	{ query: 'z' },
	{ limit: 1 },
	{ limit: 50, includeSchemas: true },
]

describe('the OpenAPI search', () => {
	it('matches the un-indexed search, query by query', async () => {
		const spec = await getHareOpenApiSpec()
		for (const query of queries) {
			const input = SearchOpenApiQuery.parse(query)
			expect(searchOpenApiDocument(spec, input), JSON.stringify(query)).toEqual(
				legacySearch(spec, input),
			)
		}
	})

	it('returns the same results however often it is asked', async () => {
		const spec = await getHareOpenApiSpec()
		const input = SearchOpenApiQuery.parse({ query: 'provider' })
		const first = searchOpenApiDocument(spec, input)
		const second = searchOpenApiDocument(spec, input)
		expect(second).toEqual(first)
	})

	it("resolves a document's references only once, however often it is searched", () => {
		clearOpenApiIndexCache()
		let reads = 0
		const schema = {
			get description() {
				reads++
				return 'A provider key.'
			},
			type: 'object',
		}
		const spec: JsonRecord = {
			paths: {
				'/api/v1/keys': {
					get: {
						operationId: 'listKeys',
						responses: {
							'200': { content: { 'application/json': { schema: { $ref: '#/c/s' } } } },
						},
					},
				},
			},
			c: { s: schema },
		}

		const index = openApiIndexOf(spec)
		const afterFirst = reads
		expect(afterFirst).toBeGreaterThan(0)
		openApiIndexOf(spec)
		openApiIndexOf(spec)
		expect(reads).toBe(afterFirst)
		expect(index).toHaveLength(1)
	})

	it('keeps one index per document', () => {
		const spec: JsonRecord = { paths: { '/a': { get: { operationId: 'a' } } } }
		const other: JsonRecord = { paths: { '/b': { get: { operationId: 'b' } } } }
		expect(openApiIndexOf(spec)).toHaveLength(1)
		expect(openApiIndexOf(other)).toHaveLength(1)
		expect(openApiIndexOf(spec)[0]?.operationId).toBe('a')
	})

	it('memoizes shared cycle-free $refs across endpoints within a single build', () => {
		clearOpenApiIndexCache()
		let reads = 0
		const sharedSchema = {
			get description() {
				reads++
				return 'Shared entity schema'
			},
			type: 'object',
			properties: { id: { type: 'string' } },
		}
		const spec: JsonRecord = {
			paths: {
				'/a': {
					get: {
						operationId: 'getA',
						responses: {
							'200': {
								content: {
									'application/json': { schema: { $ref: '#/components/schemas/Shared' } },
								},
							},
						},
					},
				},
				'/b': {
					post: {
						operationId: 'postB',
						requestBody: {
							content: { 'application/json': { schema: { $ref: '#/components/schemas/Shared' } } },
						},
						responses: {
							'200': {
								content: {
									'application/json': { schema: { $ref: '#/components/schemas/Shared' } },
								},
							},
						},
					},
				},
			},
			components: { schemas: { Shared: sharedSchema } },
		}

		const index = openApiIndexOf(spec)
		expect(index).toHaveLength(2)
		expect(reads).toBe(1)
		expect(
			searchOpenApiDocument(
				spec,
				SearchOpenApiQuery.parse({ query: 'shared', includeSchemas: true }),
			),
		).toEqual(
			legacySearch(spec, SearchOpenApiQuery.parse({ query: 'shared', includeSchemas: true })),
		)
	})

	it('matches legacySearch for mutually cyclic $refs referenced from multiple endpoints', () => {
		clearOpenApiIndexCache()
		const spec: JsonRecord = {
			paths: {
				'/a': {
					get: {
						operationId: 'getA',
						responses: {
							'200': {
								content: { 'application/json': { schema: { $ref: '#/components/schemas/NodeA' } } },
							},
						},
					},
				},
				'/b': {
					get: {
						operationId: 'getB',
						responses: {
							'200': {
								content: { 'application/json': { schema: { $ref: '#/components/schemas/NodeB' } } },
							},
						},
					},
				},
			},
			components: {
				schemas: {
					NodeA: {
						type: 'object',
						description: 'Alpha node',
						properties: { next: { $ref: '#/components/schemas/NodeB' } },
					},
					NodeB: {
						type: 'object',
						description: 'Beta node',
						properties: { prev: { $ref: '#/components/schemas/NodeA' } },
					},
				},
			},
		}

		const input = SearchOpenApiQuery.parse({ query: 'node', includeSchemas: true })
		expect(searchOpenApiDocument(spec, input)).toEqual(legacySearch(spec, input))
	})
})
