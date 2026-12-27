// Surface parity & drift guard: ensures @hare/core's registry, OpenAPI (/api/v1/openapi/json),
// and MCP (/mcp) stay in sync, and verifies BYOK + searchOpenApi work end-to-end over MCP.
import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { getHareOpenApiSpec, isMcpExcludedOperation, operations, type Principal } from '@hare/core'
import { createDb } from '@hare/data'
import { createMcpHandler } from 'agents/mcp/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import { createHareMcpServer } from '../src/lib/mcp.server'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

/** Non-operation HTTP-only helper routes in `packages/core/src/api.ts`. */
const HTTP_ONLY_HELPER_OPERATION_IDS = new Set([
	'isPlatformAdmin',
	'getInviteInfo',
	'setInviteCookie',
	'clearInviteCookie',
	'downloadAgentFile',
])

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

function toOpenApiPath(opPath: string): string {
	return `/api/v1${opPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`
}

async function parseMcpResponse<T>(res: Response): Promise<T> {
	const contentType = res.headers.get('content-type') ?? ''
	if (contentType.includes('text/event-stream')) {
		const text = await res.text()
		const dataLine = text
			.split('\n')
			.find((line) => line.startsWith('data: '))
			?.slice(6)
		if (!dataLine) throw new Error(`No data line in SSE response: ${text}`)
		return JSON.parse(dataLine) as T
	}
	return (await res.json()) as T
}

async function mcpCall(
	handler: (request: Request) => Promise<Response>,
	body: Record<string, unknown>,
	extraHeaders: Record<string, string> = {},
) {
	const res = await handler(
		new Request(`${BASE}/mcp`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				origin: BASE,
				...extraHeaders,
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
		}),
	)
	expect(res.status).toBe(200)
	return parseMcpResponse<{
		result?: {
			tools?: Array<{ name: string }>
			isError?: boolean
			content?: Array<{ type: string; text: string }>
		}
		error?: { code: number; message: string }
	}>(res)
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('Surface parity (registry <-> OpenAPI <-> MCP)', () => {
	it('keeps every registered operation in sync across OpenAPI and MCP tools', async () => {
		const res = await exports.default.fetch(`${BASE}/api/v1/openapi/json`)
		expect(res.status).toBe(200)
		const doc = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()

		// 1. Registry has no duplicate operation names.
		const opNames = operations.map((op) => op.name)
		expect(new Set(opNames).size).toBe(opNames.length)

		// 2. Every registered operation is published in OpenAPI at the expected path & method.
		for (const op of operations) {
			const openApiPath = toOpenApiPath(op.http.path)
			const method = op.http.method.toLowerCase()
			expect(
				doc.paths[openApiPath]?.[method]?.operationId,
				`OpenAPI missing ${op.http.method} ${openApiPath} (${op.name})`,
			).toBe(op.name)
		}

		// 3. Every OpenAPI operationId belongs to the registry or the explicit HTTP-only helper list.
		const registeredSet = new Set(opNames)
		for (const [path, pathItem] of Object.entries(doc.paths)) {
			if (path.endsWith('/*')) continue
			for (const method of HTTP_METHODS) {
				const operationId = pathItem[method]?.operationId
				if (!operationId) continue
				expect(
					registeredSet.has(operationId) || HTTP_ONLY_HELPER_OPERATION_IDS.has(operationId),
					`OpenAPI route ${method.toUpperCase()} ${path} (${operationId}) is missing from @hare/core registry`,
				).toBe(true)
			}
		}

		// 4. Every non-excluded operation in the registry is exposed by `/mcp` `tools/list`.
		const { headers } = await signUp('mcp-parity-list@example.com')
		const cookie = headers.get('cookie') ?? ''
		const listPayload = await mcpCall(
			(req) => exports.default.fetch(req),
			{ method: 'tools/list' },
			{ cookie },
		)
		const mcpToolNames = new Set((listPayload.result?.tools ?? []).map((t) => t.name))
		const expectedMcpOps = operations.filter((op) => !isMcpExcludedOperation(op))
		for (const op of expectedMcpOps) {
			expect(mcpToolNames.has(op.name), `MCP tools/list missing ${op.name}`).toBe(true)
		}

		// 5. Explicitly guard BYOK + OpenAPI discovery tools in MCP.
		for (const required of [
			'listOrgProviderKeys',
			'addOrgProviderKey',
			'rotateOrgProviderKey',
			'testOrgProviderKey',
			'deleteOrgProviderKey',
			'searchOpenApi',
		]) {
			expect(mcpToolNames.has(required), `MCP missing required tool ${required}`).toBe(true)
		}
	})

	it('executes BYOK CRUD/test and searchOpenApi through MCP without leaking secrets', async () => {
		const { user, headers } = await signUp('mcp-byok-parity@example.com')
		const { organizationId } = await requireMember({ auth, headers })
		const principal: Principal = {
			user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
			activeOrganizationId: organizationId,
			isPlatformAdmin: async () => false,
		}

		const byokKek = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
		const secret = 'sk-mcp-parity-secret-9876'
		const mcpHandler = createMcpHandler(
			() =>
				createHareMcpServer({
					deps: {
						db,
						byokKek,
						fetch: () => Promise.resolve(new Response('{"data":[]}')),
						getOpenApiSpec: getHareOpenApiSpec,
					},
					principal,
				}),
			{
				route: '/mcp',
				corsOptions: false,
				allowedOriginHostnames: ['hare.test'],
			},
		)
		const runMcp = (body: Record<string, unknown>) => mcpCall((req) => mcpHandler.fetch(req), body)

		const addPayload = await runMcp({
			method: 'tools/call',
			params: {
				name: 'addOrgProviderKey',
				arguments: {
					orgId: organizationId,
					provider: 'cfgateway',
					apiKey: secret,
					gatewayId: 'tern',
					baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/tern/compat',
				},
			},
		})
		expect(addPayload.result?.isError).toBeFalsy()
		const addText = addPayload.result?.content?.[0]?.text ?? ''
		expect(addText).not.toContain(secret)
		expect(addText).toContain('"last4":"9876"')
		expect(addText).toContain('"gatewayId":"tern"')
		expect(addText).toContain('"status":"active"')

		const listPayload = await runMcp({
			method: 'tools/call',
			params: {
				name: 'listOrgProviderKeys',
				arguments: { orgId: organizationId },
			},
		})
		expect(listPayload.result?.isError).toBeFalsy()
		const listText = listPayload.result?.content?.[0]?.text ?? ''
		expect(listText).not.toContain(secret)
		expect(listText).toContain('"provider":"cfgateway"')

		const testPayload = await runMcp({
			method: 'tools/call',
			params: {
				name: 'testOrgProviderKey',
				arguments: { orgId: organizationId, provider: 'cfgateway' },
			},
		})
		expect(testPayload.result?.isError).toBeFalsy()
		const testText = testPayload.result?.content?.[0]?.text ?? ''
		expect(testText).not.toContain(secret)
		expect(testText).toContain('"ok":true')

		const deletePayload = await runMcp({
			method: 'tools/call',
			params: {
				name: 'deleteOrgProviderKey',
				arguments: { orgId: organizationId, provider: 'cfgateway' },
			},
		})
		expect(deletePayload.result?.isError).toBeFalsy()
		expect(deletePayload.result?.content?.[0]?.text).toContain('"deleted":true')

		const searchPayload = await runMcp({
			method: 'tools/call',
			params: {
				name: 'searchOpenApi',
				arguments: { query: 'provider-keys', includeSchemas: true, limit: 10 },
			},
		})
		expect(searchPayload.result?.isError).toBeFalsy()
		const searchJson = JSON.parse(searchPayload.result?.content?.[0]?.text ?? '{}') as {
			totalMatches: number
			endpoints: Array<{ path: string; method: string; operationId: string | null }>
		}
		expect(searchJson.totalMatches).toBeGreaterThanOrEqual(5)
		expect(searchJson.endpoints.some((e) => e.operationId === 'listOrgProviderKeys')).toBe(true)
		expect(searchJson.endpoints.some((e) => e.operationId === 'addOrgProviderKey')).toBe(true)
	})
})
