import type { Api } from '@hare/core'
import { treaty } from '@elysiajs/eden'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as apiClientModule from '../src/lib/api-client'
import {
	deleteMcpHeaderSecret,
	deleteSecret,
	getMcpHeaderSecretStatus,
	getSecretStatus,
	mcpHeaderSecretQueryKey,
	mcpHeaderSecretsQueryKey,
	mcpServerSecretQuery,
	mcpServerSecretQueryKey,
	mcpServerSecretsQueryKey,
	putMcpHeaderSecret,
	putSecret,
} from '../src/lib/mcp-header-secrets'

type CapturedRequest = {
	url: string
	method: string
	body: string | null
}

const state = {
	requests: [] as CapturedRequest[],
	responses: [] as Response[],
}

const ORG = 'org_1'
const AGENT = 'agent_1'
const SERVER = 'github'
const SECRET_PATH = `${ORG}/agents/${AGENT}/mcp-servers/${SERVER}/secret`
const BASE = 'https://hare.test/api/v1/orgs'

const statusResponse = (body: {
	configured: boolean
	headerName: string | null
	updatedAt: string | null
}) => Response.json(body)

const spyOnConsole = () =>
	(['log', 'info', 'debug', 'warn', 'error'] as const).map((method) =>
		vi.spyOn(console, method).mockImplementation(() => {}),
	)

// Route the helpers' Eden calls through a real treaty client with a recording fetcher so the
// tests verify the actual URL, method, and JSON body without a network or session.
function installRecordingClient() {
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init)
		state.requests.push({
			url: request.url,
			method: request.method,
			body: request.method === 'GET' || request.method === 'DELETE' ? null : await request.text(),
		})
		const response = state.responses.shift()
		if (!response) throw new Error(`No mocked response queued for ${request.method} ${request.url}`)
		return response
	}) as unknown as typeof fetch
	const v1 = treaty<Api>('https://hare.test', {
		...apiClientModule.EDEN_TREATY_OPTIONS,
		fetcher,
	}).api.v1
	vi.spyOn(apiClientModule, 'apiClient').mockResolvedValue({ v1 })
}

beforeEach(() => {
	state.requests.length = 0
	state.responses.length = 0
	vi.restoreAllMocks()
	installRecordingClient()
})

describe('MCP header secret client helpers', () => {
	it('GETs status from the per-server secret route and returns only status fields', async () => {
		const body = {
			configured: true,
			headerName: 'Authorization',
			updatedAt: '2026-01-02T03:04:05.000Z',
		}
		state.responses.push(statusResponse(body))

		const result = await getSecretStatus(ORG, AGENT, SERVER)

		expect(result).toEqual(body)
		expect(result).not.toHaveProperty('secret')
		expect(state.requests).toEqual([{ url: `${BASE}/${SECRET_PATH}`, method: 'GET', body: null }])
	})

	it('PUTs headerName and secret to the per-server secret route and returns status only', async () => {
		const secret = 'Bearer super-secret-token-123'
		const consoleSpies = spyOnConsole()
		state.responses.push(
			statusResponse({
				configured: true,
				headerName: 'X-API-Key',
				updatedAt: '2026-01-02T03:04:05.000Z',
			}),
		)

		const result = await putSecret(ORG, AGENT, SERVER, {
			headerName: 'X-API-Key',
			secret,
		})

		expect(result).toEqual({
			configured: true,
			headerName: 'X-API-Key',
			updatedAt: '2026-01-02T03:04:05.000Z',
		})
		expect(JSON.stringify(result)).not.toContain(secret)

		expect(state.requests).toHaveLength(1)
		const [request] = state.requests
		expect(request?.method).toBe('PUT')
		expect(request?.url).toBe(`${BASE}/${SECRET_PATH}`)
		expect(JSON.parse(request?.body ?? '{}')).toEqual({
			agentId: AGENT,
			serverName: SERVER,
			headerName: 'X-API-Key',
			secret,
		})

		// The helper must not log the secret through any console channel.
		for (const spy of consoleSpies) {
			expect(spy).not.toHaveBeenCalled()
		}
	})

	it('DELETEs the per-server secret route and returns the cleared status', async () => {
		state.responses.push(statusResponse({ configured: false, headerName: null, updatedAt: null }))

		const result = await deleteSecret(ORG, AGENT, SERVER)

		expect(result).toEqual({ configured: false, headerName: null, updatedAt: null })
		expect(state.requests).toEqual([
			{ url: `${BASE}/${SECRET_PATH}`, method: 'DELETE', body: null },
		])
	})

	it('surfaces server errors without echoing the submitted secret', async () => {
		const secret = 'Bearer never-echo-this-token'
		state.responses.push(
			Response.json(
				{ error: 'BAD_REQUEST', message: 'Invalid HTTP header name.' },
				{ status: 400 },
			),
		)

		let thrown: unknown
		try {
			await putSecret(ORG, AGENT, SERVER, { headerName: 'Bad Header', secret })
		} catch (error) {
			thrown = error
		}

		expect(thrown).toBeInstanceOf(Error)
		expect((thrown as Error).message).toBe('Invalid HTTP header name.')
		expect((thrown as Error).message).not.toContain(secret)
	})

	it('exposes stable react-query keys without any secret values', async () => {
		const prefix = mcpServerSecretsQueryKey(ORG, AGENT)
		const exact = mcpServerSecretQueryKey(ORG, AGENT, SERVER)
		expect(prefix).toEqual(['agents', ORG, AGENT, 'mcp-servers'])
		expect(exact).toEqual(['agents', ORG, AGENT, 'mcp-servers', SERVER, 'secret'])
		expect(JSON.stringify(exact)).not.toMatch(/secret-value|Bearer/)

		const query = mcpServerSecretQuery(ORG, AGENT, SERVER)
		expect(query.queryKey).toEqual(exact)
		expect(query.enabled).toBe(true)
		expect(mcpServerSecretQuery(ORG, AGENT, '').enabled).toBe(false)

		const body = { configured: false, headerName: null, updatedAt: null }
		state.responses.push(statusResponse(body))
		const data = await query.queryFn?.({} as never)
		expect(data).toEqual(body)
		expect(state.requests).toEqual([{ url: `${BASE}/${SECRET_PATH}`, method: 'GET', body: null }])
	})
})

describe('MCP header secret client alias exports', () => {
	it('re-exports the helper aliases used by the MCP settings control', () => {
		expect(mcpHeaderSecretQueryKey(ORG, AGENT, SERVER)).toEqual(
			mcpServerSecretQueryKey(ORG, AGENT, SERVER),
		)
		expect(mcpHeaderSecretsQueryKey(ORG, AGENT)).toEqual(mcpServerSecretsQueryKey(ORG, AGENT))
		expect(putMcpHeaderSecret).toBe(putSecret)
		expect(deleteMcpHeaderSecret).toBe(deleteSecret)
		expect(getMcpHeaderSecretStatus).toBe(getSecretStatus)
	})
})
