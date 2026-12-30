// The searchable view of an OpenAPI document: every endpoint, with its references resolved once.
// A search then only scores text, instead of resolving the whole document again on every query.
export const OPENAPI_HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

export type JsonRecord = Record<string, unknown>

export interface OpenApiIndexParameter {
	name: string
	in: string
	required: boolean
	/** The parameter's schema, with every reference resolved. */
	schema: unknown
}

export interface OpenApiIndexEntry {
	method: string
	path: string
	operationId: string | null
	summary: string | null
	description: string | null
	/** The parameter's schema, with every reference resolved. */
	parameters: OpenApiIndexParameter[]
	/** The request body's schema, with every reference resolved; null when the endpoint has none. */
	requestBodySchema: unknown
	/** The 2xx response's schema, with every reference resolved; null when the endpoint has none. */
	responseSchema: unknown
	/** The method, path, operation id, summary and description, lowercased. */
	primary: string
	/** The operation id and path, lowercased: what a token scores against. */
	operationIdLower: string | null
	pathLower: string
	/** The primary text plus the schema terms, lowercased: what a token is matched against. */
	haystack: string
}

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveRefWithMemo(
	node: unknown,
	spec: JsonRecord,
	visited: Set<string>,
	memo: Map<string, unknown> | undefined,
): { value: unknown; hasCycle: boolean } {
	if (!isRecord(node)) {
		if (!Array.isArray(node)) return { value: node, hasCycle: false }
		let hasCycle = false
		const out = node.map((item) => {
			const res = resolveRefWithMemo(item, spec, visited, memo)
			if (res.hasCycle) hasCycle = true
			return res.value
		})
		return { value: out, hasCycle }
	}

	const ref = typeof node.$ref === 'string' ? node.$ref : null
	if (ref && ref.startsWith('#/')) {
		if (visited.has(ref)) {
			// Cycle detected: keep raw node shape (matching original resolveRef) and skip memoizing ancestors.
			const out: JsonRecord = {}
			for (const [k, v] of Object.entries(node)) {
				out[k] = resolveRefWithMemo(v, spec, visited, memo).value
			}
			return { value: out, hasCycle: true }
		}
		if (memo?.has(ref)) {
			return { value: memo.get(ref), hasCycle: false }
		}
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
			visited.add(ref)
			const res = resolveRefWithMemo(current, spec, visited, memo)
			visited.delete(ref)
			// Only memoize completely cycle-free subgraphs so results never depend on `visited`.
			if (memo && !res.hasCycle) {
				memo.set(ref, res.value)
			}
			return res
		}
	}

	let hasCycle = false
	const out: JsonRecord = {}
	for (const [k, v] of Object.entries(node)) {
		const res = resolveRefWithMemo(v, spec, visited, memo)
		out[k] = res.value
		if (res.hasCycle) hasCycle = true
	}
	return { value: out, hasCycle }
}

/** Resolves a node's `$ref` (and every `$ref` inside it) against the document. */
export function resolveRef(
	node: unknown,
	spec: JsonRecord,
	visited: Set<string> = new Set(),
	memo?: Map<string, unknown>,
): unknown {
	return resolveRefWithMemo(node, spec, new Set(visited), memo).value
}

/** Collects the searchable words of a schema: its descriptions, titles and property names. */
export function collectSchemaTerms(node: unknown, out: string[], depth = 0): void {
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

function requestBodySchemaOf(
	operation: JsonRecord,
	spec: JsonRecord,
	memo: Map<string, unknown>,
): unknown {
	if (!isRecord(operation.requestBody) || !isRecord(operation.requestBody.content)) return null
	const jsonMedia =
		operation.requestBody.content['application/json'] ??
		Object.values(operation.requestBody.content)[0]
	if (!isRecord(jsonMedia) || jsonMedia.schema === undefined) return null
	return resolveRef(jsonMedia.schema, spec, new Set(), memo)
}

function responseSchemaOf(
	operation: JsonRecord,
	spec: JsonRecord,
	memo: Map<string, unknown>,
): unknown {
	if (!isRecord(operation.responses)) return null
	const responseEntry =
		operation.responses['200'] ??
		operation.responses['201'] ??
		Object.entries(operation.responses).find(([status]) => status.startsWith('2'))?.[1]
	if (!isRecord(responseEntry) || !isRecord(responseEntry.content)) return null
	const jsonMedia =
		responseEntry.content['application/json'] ?? Object.values(responseEntry.content)[0]
	if (!isRecord(jsonMedia) || jsonMedia.schema === undefined) return null
	return resolveRef(jsonMedia.schema, spec, new Set(), memo)
}

/** Every endpoint of the document, in document order, with its references resolved. */
export function buildOpenApiIndex(spec: JsonRecord): OpenApiIndexEntry[] {
	const paths = isRecord(spec.paths) ? spec.paths : {}
	const entries: OpenApiIndexEntry[] = []
	// Memoize cycle-free `$ref` targets across endpoints so shared schemas resolve once.
	const refMemo = new Map<string, unknown>()

	for (const [path, rawPathItem] of Object.entries(paths)) {
		if (!isRecord(rawPathItem)) continue

		for (const rawMethod of OPENAPI_HTTP_METHODS) {
			const op = rawPathItem[rawMethod.toLowerCase()]
			if (!isRecord(op)) continue

			const operationId = typeof op.operationId === 'string' ? op.operationId : null
			const summary = typeof op.summary === 'string' ? op.summary : null
			const description = typeof op.description === 'string' ? op.description : null

			const rawParams = Array.isArray(op.parameters) ? op.parameters : []
			const parameters = rawParams
				.map((p) => resolveRef(p, spec, new Set(), refMemo))
				.filter(isRecord)
				.map((p) => ({
					name: typeof p.name === 'string' ? p.name : '',
					in: typeof p.in === 'string' ? p.in : 'query',
					required: Boolean(p.required),
					schema: p.schema ?? null,
				}))
				.filter((p) => p.name.length > 0)

			const requestBodySchema = requestBodySchemaOf(op, spec, refMemo)
			const responseSchema = responseSchemaOf(op, spec, refMemo)

			const schemaTerms: string[] = []
			collectSchemaTerms(requestBodySchema, schemaTerms)
			collectSchemaTerms(responseSchema, schemaTerms)
			for (const p of parameters) schemaTerms.push(p.name)

			const primary = [rawMethod, path, operationId ?? '', summary ?? '', description ?? '']
				.join(' ')
				.toLowerCase()

			entries.push({
				method: rawMethod,
				path,
				operationId,
				summary,
				description,
				parameters,
				requestBodySchema,
				responseSchema,
				primary,
				operationIdLower: operationId?.toLowerCase() ?? null,
				pathLower: path.toLowerCase(),
				haystack: `${primary} ${schemaTerms.join(' ').toLowerCase()}`,
			})
		}
	}

	return entries
}

// One index per document: the same document object is searched again and again, so its
// references are resolved once instead of once per query.
let indexCache = new WeakMap<JsonRecord, OpenApiIndexEntry[]>()

/** The index of a document, built on first use and kept for the document's lifetime. */
export function openApiIndexOf(spec: JsonRecord): OpenApiIndexEntry[] {
	const cached = indexCache.get(spec)
	if (cached) return cached
	const index = buildOpenApiIndex(spec)
	indexCache.set(spec, index)
	return index
}

/** Forgets every index (primarily for tests). */
export function clearOpenApiIndexCache(): void {
	indexCache = new WeakMap<JsonRecord, OpenApiIndexEntry[]>()
}
