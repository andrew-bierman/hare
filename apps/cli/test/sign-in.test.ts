import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished } from 'vitest'
import { runCli } from '../src/cli'
import { EXIT } from '../src/errors'
import { serverOrigin } from '../src/server-url'
import { connect } from '../src/session'
import { fakeIo, tempStore } from './helpers'

const readBody = async (req: IncomingMessage) => {
	let text = ''
	for await (const chunk of req) text += String(chunk)
	return text
}

const jwt = (claims: object) =>
	`h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s${crypto.randomUUID()}`

/** Hare's OAuth and MCP endpoints, as small as they can be. The e2e test runs against the real ones. */
async function startServer() {
	const state = {
		registrations: [] as Array<{ scope: string }>,
		refreshes: 0,
		revoked: [] as string[],
		access: '',
		refresh: '',
		scope: '',
		challenge: '',
		/** How the next agent runs end before they are answered. */
		broken: [] as Array<'stream' | 'cut' | 'socket' | 'status'>,
		runKeys: [] as unknown[],
	}
	const handle = async (req: IncomingMessage, res: ServerResponse) => {
		const origin = `http://${req.headers.host}`
		const { pathname } = new URL(req.url ?? '/', origin)
		const json = (status: number, body: unknown, headers = {}) =>
			res
				.writeHead(status, { 'content-type': 'application/json', ...headers })
				.end(JSON.stringify(body))
		const grant = () => {
			state.access = jwt({ org_id: 'org_7' })
			state.refresh = crypto.randomUUID()
			return json(200, {
				access_token: state.access,
				refresh_token: state.refresh,
				token_type: 'Bearer',
				expires_in: 3600,
				scope: state.scope,
			})
		}
		switch (pathname) {
			case '/.well-known/oauth-protected-resource/mcp':
				return json(200, {
					resource: `${origin}/mcp`,
					authorization_servers: [`${origin}/api/auth`],
				})
			case '/.well-known/oauth-authorization-server/api/auth':
				return json(200, {
					issuer: `${origin}/api/auth`,
					authorization_endpoint: `${origin}/authorize`,
					token_endpoint: `${origin}/token`,
					registration_endpoint: `${origin}/register`,
					revocation_endpoint: `${origin}/revoke`,
					response_types_supported: ['code'],
					code_challenge_methods_supported: ['S256'],
					token_endpoint_auth_methods_supported: ['none'],
				})
			case '/register': {
				const metadata = JSON.parse(await readBody(req)) as { scope: string }
				state.registrations.push(metadata)
				return json(201, { ...metadata, client_id: `client_${state.registrations.length}` })
			}
			case '/token': {
				const form = new URLSearchParams(await readBody(req))
				if (form.get('grant_type') === 'refresh_token') {
					if (form.get('refresh_token') !== state.refresh)
						return json(400, { error: 'invalid_grant' })
					state.refreshes++
					return grant()
				}
				const challenge = createHash('sha256')
					.update(form.get('code_verifier') ?? '')
					.digest('base64url')
				if (form.get('code') !== 'good-code' || challenge !== state.challenge) {
					return json(400, { error: 'invalid_grant' })
				}
				return grant()
			}
			case '/revoke':
				state.revoked.push(new URLSearchParams(await readBody(req)).get('token') ?? '')
				return json(200, {})
			case '/mcp':
				break
			default:
				return json(404, {})
		}
		if (req.method !== 'POST') return res.writeHead(405).end()
		if (req.headers.authorization !== `Bearer ${state.access}`) {
			return json(401, {}, { 'www-authenticate': 'Bearer error="invalid_token"' })
		}
		const { id, method, params } = JSON.parse(await readBody(req)) as {
			id?: number
			method: string
			params?: { name?: string; protocolVersion?: string; arguments?: Record<string, unknown> }
		}
		if (id === undefined) return res.writeHead(202).end()
		const reply = (result: unknown) => json(200, { jsonrpc: '2.0', id, result })
		if (method === 'initialize') {
			return reply({
				protocolVersion: params?.protocolVersion,
				capabilities: { tools: {} },
				serverInfo: { name: 'hare', version: '1' },
			})
		}
		if (params?.name === 'listAgents') {
			return json(
				403,
				{},
				{ 'www-authenticate': 'Bearer error="insufficient_scope", scope="hare:write"' },
			)
		}
		if (params?.name === 'runAgent') {
			state.runKeys.push(params.arguments?.idempotencyKey)
			const broken = state.broken.shift()
			if (broken === 'status') return json(502, {})
			if (broken === 'socket') return req.socket.destroy()
			res.writeHead(200, { 'content-type': 'text/event-stream' })
			res.write(': open\n\n')
			if (broken === 'stream') return res.end()
			if (broken === 'cut') return setTimeout(() => req.socket.destroy(), 20)
			const run = { text: 'Reviewed', costMicroUsd: 1, model: null, answeredBy: null }
			const result = { content: [{ type: 'text', text: JSON.stringify(run) }] }
			return res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`)
		}
		const me = { user: { name: 'Ada', email: 'ada@hare.test' }, orgs: [] }
		return reply({ content: [{ type: 'text', text: JSON.stringify(me) }] })
	}
	const server = createServer((req, res) => void handle(req, res))
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	onTestFinished(() => {
		server.closeAllConnections()
		server.close()
	})
	return { state, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

/** A machine with its own credentials, whose browser answers the consent page as told. */
async function machine(
	server: Awaited<ReturnType<typeof startServer>>,
	answer: Record<string, string> = { code: 'good-code' },
) {
	const store = await tempStore()
	const visited: number[] = []
	const hare = async (...argv: string[]) => {
		const terminal = fakeIo({
			openBrowser: (href) => {
				const url = new URL(href)
				server.state.scope = url.searchParams.get('scope') ?? ''
				server.state.challenge = url.searchParams.get('code_challenge') ?? ''
				const back = (state: string) => {
					const target = new URL(url.searchParams.get('redirect_uri') ?? '')
					target.search = new URLSearchParams({ ...answer, state }).toString()
					return fetch(target).then((res) => void visited.push(res.status))
				}
				// A page that does not know the state must not be able to end or complete the sign-in.
				void back('guess').then(() => back(url.searchParams.get('state') ?? ''))
			},
		})
		const exitCode = await runCli({ io: terminal.io, store, connect }, argv)
		return { exitCode, stdout: terminal.stdout(), stderr: terminal.stderr() }
	}
	return { store, visited, hare }
}

describe('signing in', () => {
	it('signs in through the browser and keeps the tokens to their owner', async () => {
		const server = await startServer()
		const { store, visited, hare } = await machine(server)
		const login = await hare('login', '--server', server.origin)
		expect(login).toMatchObject({ exitCode: EXIT.ok, stdout: expect.stringContaining('Ada') })
		expect(visited).toEqual([400, 200])
		expect(server.state.scope).toBe('hare:read hare:write offline_access')
		expect((await stat(store.path)).mode & 0o777).toBe(0o600)
		// The next command finds the server by itself.
		expect((await hare('whoami')).stdout).toContain(server.origin)
		expect((await store.read()).current).toBe(server.origin)
	})

	it('reports a refusal and stores nothing', async () => {
		const server = await startServer()
		const { store, hare } = await machine(server, { error: 'access_denied' })
		const login = await hare('login', '--server', server.origin)
		expect(login.exitCode).toBe(EXIT.failed)
		expect(login.stderr).toContain('You denied access.')
		expect((await store.server(server.origin)).tokens).toBeUndefined()
	})

	it('registers again only when it asks for more', async () => {
		const server = await startServer()
		const { hare } = await machine(server)
		await hare('login', '--server', server.origin, '--read-only')
		await hare('login', '--read-only')
		expect(server.state.registrations).toHaveLength(1)
		await hare('login')
		expect(server.state.registrations.map(({ scope }) => scope)).toEqual([
			'hare:read offline_access',
			'hare:read hare:write offline_access',
		])
	})

	it('refreshes an expired token without the browser', async () => {
		const server = await startServer()
		const { store, hare } = await machine(server)
		await hare('login', '--server', server.origin)
		server.state.access = 'expired'
		expect((await hare('whoami')).exitCode).toBe(EXIT.ok)
		expect(server.state.refreshes).toBe(1)
		expect((await store.server(server.origin)).tokens?.refresh_token).toBe(server.state.refresh)
	})

	it('asks to sign in again once access is revoked', async () => {
		const server = await startServer()
		const { hare } = await machine(server)
		await hare('login', '--server', server.origin)
		Object.assign(server.state, { access: 'gone', refresh: 'gone' })
		const { exitCode, stderr } = await hare('whoami')
		expect(exitCode).toBe(EXIT.signedOut)
		expect(stderr).toContain('Run `hare login`.')
	})

	it('explains a missing scope', async () => {
		const server = await startServer()
		const { hare } = await machine(server)
		await hare('login', '--server', server.origin, '--read-only')
		const { exitCode, stderr } = await hare('agents')
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr).toContain('needs the hare:write scope')
		expect(stderr).toContain('read-only')
	})

	it('gets a reply through every way a connection can be lost', async () => {
		const server = await startServer()
		const { hare } = await machine(server)
		await hare('login', '--server', server.origin)
		server.state.broken = ['stream', 'cut', 'socket', 'status']
		const { exitCode, stdout } = await hare('run', 'agent_1', 'hi')
		expect({ exitCode, stdout }).toEqual({ exitCode: EXIT.ok, stdout: 'Reviewed' })
		expect(server.state.runKeys).toHaveLength(5)
		expect(new Set(server.state.runKeys).size).toBe(1)
	})

	it('signs out here and on the server', async () => {
		const server = await startServer()
		const { store, hare } = await machine(server)
		await hare('login', '--server', server.origin)
		const { refresh } = server.state
		const { stderr } = await hare('logout')
		expect(server.state.revoked).toEqual([refresh])
		expect(stderr).not.toContain('did not confirm')
		expect((await store.server(server.origin)).tokens).toBeUndefined()
		expect((await hare('whoami')).exitCode).toBe(EXIT.signedOut)
	})
})

describe('serverOrigin', () => {
	it('keeps the origin and assumes https', () => {
		expect(serverOrigin('hare.example.com/agents')).toBe('https://hare.example.com')
		expect(serverOrigin('http://localhost:5173/')).toBe('http://localhost:5173')
	})

	it('never sends tokens over plain HTTP to another machine', () => {
		expect(() => serverOrigin('http://hare.example.com')).toThrow('must use https')
		expect(() => serverOrigin('ftp://hare.example.com')).toThrow('not a server URL')
	})
})
