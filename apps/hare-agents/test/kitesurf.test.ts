import { type BrowserBinding, BrowserSession } from 'agents/browser'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { kitesurfSource, kitesurfTool } from '../src/kitesurf'

interface CdpRequest {
	id: number
	method: string
	params?: { url?: string; targetId?: string }
	sessionId?: string
}

/** One browser per socket, answering the few CDP commands the tests send. */
function serveCdp(socket: WebSocket) {
	const tabs = new Map<string, string>()
	const sessions = new Map<string, string>()

	const answer = ({ method, params, sessionId }: CdpRequest): unknown => {
		const targetId = sessions.get(sessionId ?? '')
		switch (method) {
			case 'Target.getTargets':
				return {
					targetInfos: [...tabs].map(([id, url]) => ({ targetId: id, type: 'page', url })),
				}
			case 'Target.createTarget': {
				const id = crypto.randomUUID()
				tabs.set(id, params?.url ?? '')
				return { targetId: id }
			}
			case 'Target.attachToTarget': {
				const id = crypto.randomUUID()
				sessions.set(id, params?.targetId ?? '')
				return { sessionId: id }
			}
			case 'Page.navigate':
				if (targetId) tabs.set(targetId, params?.url ?? '')
				return targetId && { frameId: 'frame' }
			case 'Runtime.evaluate':
				return targetId && { result: { type: 'string', value: tabs.get(targetId) } }
		}
	}

	socket.addEventListener('message', ({ data }) => {
		const request: CdpRequest = JSON.parse(String(data))
		const result = answer(request)
		const error = { code: -32601, message: `'${request.method}' wasn't found` }
		socket.send(JSON.stringify({ id: request.id, ...(result ? { result } : { error }) }))
	})
}

function fakeKitesurf() {
	const requests: { url: URL; upgrade: string | null }[] = []
	const closed: boolean[] = []
	const binding: BrowserBinding = {
		fetch: async (input, init) => {
			const request = new Request(input, init)
			requests.push({ url: new URL(request.url), upgrade: request.headers.get('upgrade') })
			const { 0: client, 1: server } = new WebSocketPair()
			const index = closed.push(false) - 1
			server.accept()
			server.addEventListener('close', () => {
				closed[index] = true
			})
			serveCdp(server)
			return new Response(null, { status: 101, webSocket: client })
		},
	}
	return { binding, requests, closed }
}

const noSocket: BrowserBinding = { fetch: async () => new Response('Unavailable', { status: 503 }) }

const navigate = (url: string) => ({
	method: 'Page.navigate',
	params: { url },
	sessionId: 'active',
})
const readUrl = {
	method: 'Runtime.evaluate',
	params: { expression: 'location.href', returnByValue: true },
	sessionId: 'active',
}

describe('kitesurfSource', () => {
	it('asks the binding for Kitesurf without any Chromium-only option', async () => {
		const { binding, requests } = fakeKitesurf()
		const { cdp } = await kitesurfSource(binding).connect()
		cdp.disconnect()
		expect(requests).toHaveLength(1)
		expect(requests[0]?.upgrade).toBe('websocket')
		expect(requests[0]?.url.pathname).toBe('/v1/devtools/browser')
		expect([...(requests[0]?.url.searchParams ?? [])]).toEqual([['browser', 'kitesurf']])
	})

	it('opens a new browser on every connect and never carries a tab over', async () => {
		const { binding, requests } = fakeKitesurf()
		const source = kitesurfSource(binding)
		const first = await source.connect({ scope: 'chat' })
		await first.setActiveTarget('tab-1')
		const second = await source.connect({ scope: 'chat' })

		expect(requests).toHaveLength(2)
		expect(second.cdp).not.toBe(first.cdp)
		expect(second.sessionId).not.toBe(first.sessionId)
		for (const connection of [first, second]) {
			expect(connection.sessionId).toMatch(/^kitesurf:[\da-f-]{36}$/)
			expect(connection).toMatchObject({ scope: 'chat', restarted: false })
			expect(connection.activeTargetId).toBeUndefined()
			expect(await connection.targetsInOtherScopes()).toEqual(new Set())
			connection.cdp.disconnect()
		}
	})

	it('drives the active tab through a session and closes the socket with it', async () => {
		const { binding, requests, closed } = fakeKitesurf()
		const session = new BrowserSession(kitesurfSource(binding))
		await session.send(navigate('https://hare.test/'))
		expect(await session.send(readUrl)).toEqual({
			result: { type: 'string', value: 'https://hare.test/' },
		})
		expect(requests).toHaveLength(1)
		expect(closed).toEqual([false])

		expect(await session.close()).toMatchObject({ restarted: false, notices: [] })
		await vi.waitFor(() => expect(closed).toEqual([true]))
	})

	it('rejects spec() and passes a protocol error on', async () => {
		const { binding } = fakeKitesurf()
		const session = new BrowserSession(kitesurfSource(binding))
		await expect(session.spec()).rejects.toThrow('Kitesurf serves no protocol spec')
		await expect(session.send({ method: 'Page.printToPDF', sessionId: 'active' })).rejects.toThrow(
			"'Page.printToPDF' wasn't found",
		)
		await session.close()
	})

	it('fails to connect when the binding returns no WebSocket', async () => {
		await expect(kitesurfSource(noSocket).connect()).rejects.toThrow('did not return a WebSocket')
	})
})

describe('kitesurfTool', () => {
	const setup = (binding: BrowserBinding) => {
		if (!env.LOADER) throw new Error('The test Worker needs its LOADER binding')
		const tool = kitesurfTool({ binding, loader: env.LOADER })
		return { tool, run: (code: string) => tool.execute({ code }, {}) }
	}
	const visit = `await browser.cdp(${JSON.stringify(navigate('https://hare.test/'))})`
	const read = `(await browser.cdp(${JSON.stringify(readUrl)})).result.value`

	it('describes a browser that ends with the run, not the persistent Chrome of the SDK', () => {
		const { description } = setup(noSocket).tool
		expect(description).toContain('Each run gets a new, empty browser that ends with the run')
		expect(description).toContain('Screenshots are not supported')
		expect(description).toContain('override window.alert, window.confirm and window.prompt')
		for (const name of ['cdp', 'attachToTarget', 'getDebugLog', 'clearDebugLog']) {
			expect(description).toContain(`- \`browser.${name}(`)
		}
		expect(description).not.toMatch(/persist|between runs|later runs|still there next time/)
		expect(description).not.toMatch(/browser\.spec|browser_screenshot|Ignore any advice/)
	})

	it('runs code in a new browser each time and closes each one', async () => {
		const { binding, closed } = fakeKitesurf()
		const { run } = setup(binding)
		const first = await run(`async () => { ${visit}; return ${read} }`)
		expect(first).toMatchObject({ status: 'completed', result: 'https://hare.test/' })

		const second = await run(`async () => ${read}`)
		expect(second).toMatchObject({ status: 'completed', result: 'about:blank' })
		expect(second.notice).toBeUndefined()
		await vi.waitFor(() => expect(closed).toEqual([true, true]))
	})

	it('returns the error of a failed run and still closes the browser', async () => {
		const { binding, closed } = fakeKitesurf()
		const output = await setup(binding).run(
			`async () => { ${visit}; await browser.cdp({ method: 'Page.nope', sessionId: 'active' }) }`,
		)
		expect(output).toMatchObject({
			status: 'error',
			error: expect.stringContaining("'Page.nope' wasn't found"),
		})
		await vi.waitFor(() => expect(closed).toEqual([true]))
	})

	it('returns an error when no browser opens', async () => {
		expect(await setup(noSocket).run(`async () => ${read}`)).toMatchObject({
			status: 'error',
			error: expect.stringContaining('did not return a WebSocket'),
		})
	})

	it('drops a returned screenshot', async () => {
		const { binding, closed } = fakeKitesurf()
		const output = await setup(binding).run(
			`async () => { ${visit}; return { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGFyZQ==' } }`,
		)
		expect(output).toMatchObject({
			status: 'completed',
			result: expect.stringContaining('Screenshots are not supported'),
		})
		expect(JSON.stringify(output)).not.toContain('aGFyZQ==')
		await vi.waitFor(() => expect(closed).toEqual([true]))
	})
})
