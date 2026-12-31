// `GET /api/v1/openapi/search` reads `includeSchemas` from the query string, where booleans are text.
import { describe, expect, it } from 'vitest'
import { createApi } from '../src'
import { searchOpenApiDocument } from '../src/openapi-search'

const api = createApi({ db: {} as never, principal: () => Promise.resolve(null) })

async function search(query: string) {
	const res = await api.handle(new Request(`https://hare.test/api/v1/openapi/search?${query}`))
	expect(res.status).toBe(200)
	return (await res.json()) as {
		endpoints: Array<{ requestBodySchema: unknown; responseSchema: unknown }>
	}
}

describe('openapi search query booleans', () => {
	it('leaves schemas out for includeSchemas=false', async () => {
		const { endpoints } = await search('query=provider-keys&includeSchemas=false')
		expect(endpoints.length).toBeGreaterThan(0)
		for (const endpoint of endpoints) {
			expect(endpoint.requestBodySchema).toBeNull()
			expect(endpoint.responseSchema).toBeNull()
		}
	})

	it('includes schemas for includeSchemas=true', async () => {
		const { endpoints } = await search('query=provider-keys&includeSchemas=true')
		expect(endpoints.some((e) => e.responseSchema !== null)).toBe(true)
	})

	it('respects limit while reporting full totalMatches count', async () => {
		const res = await api.handle(new Request('https://hare.test/api/v1/openapi/search?limit=3'))
		expect(res.status).toBe(200)
		const body = (await res.json()) as {
			totalMatches: number
			endpoints: Array<{ path: string }>
		}
		expect(body.endpoints).toHaveLength(3)
		expect(body.totalMatches).toBeGreaterThan(3)
	})

	it('scores primary operationId/path hits above schema-only hits and filters multi-token queries', () => {
		const spec = {
			openapi: '3.1.0',
			paths: {
				'/api/v1/widgets': {
					get: {
						operationId: 'listWidgets',
						summary: 'List widgets',
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											type: 'object',
											properties: {
												gizmoToken: { type: 'string' },
											},
										},
									},
								},
							},
						},
					},
				},
				'/api/v1/gizmo-tokens': {
					post: {
						operationId: 'createGizmoToken',
						summary: 'Create gizmo token',
						parameters: [
							{ name: 'orgId', in: 'query', required: true, schema: { type: 'string' } },
						],
					},
				},
			},
		}

		const result = searchOpenApiDocument(spec, {
			query: 'gizmotoken',
			includeSchemas: false,
			limit: 1,
		})
		expect(result.totalMatches).toBe(2)
		expect(result.endpoints).toHaveLength(1)
		expect(result.endpoints[0]?.operationId).toBe('createGizmoToken')
		expect(result.endpoints[0]?.parameters[0]?.schema).toBeNull()

		const miss = searchOpenApiDocument(spec, {
			query: 'gizmotoken nonexistentterm',
			includeSchemas: false,
			limit: 10,
		})
		expect(miss.totalMatches).toBe(0)
		expect(miss.endpoints).toEqual([])
	})
})
