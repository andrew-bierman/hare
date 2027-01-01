import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { HareAgentProvider, useHareAgent } from '@/lib/hare-chat'

const connect = vi.hoisted(() => ({
	calls: [] as string[],
	delays: [] as number[],
	next: 0,
}))

vi.mock('@/lib/connect', () => ({
	connectToken: async () => {
		const index = connect.next++
		const token = `token-${index + 1}`
		connect.calls.push(token)
		await new Promise((resolve) => setTimeout(resolve, connect.delays[index] ?? 20))
		return { token }
	},
}))

class FakeSocket extends EventTarget {
	static readonly CONNECTING = 0
	static readonly OPEN = 1
	static readonly CLOSING = 2
	static readonly CLOSED = 3
	static instances: FakeSocket[] = []
	readyState = FakeSocket.CONNECTING
	readonly url: string
	constructor(url: string) {
		super()
		this.url = url
		FakeSocket.instances.push(this)
		setTimeout(() => {
			if (this.readyState !== FakeSocket.CONNECTING) return
			this.readyState = FakeSocket.OPEN
			this.dispatchEvent(new Event('open'))
		}, 0)
	}
	send() {}
	close(code = 1000, reason = '') {
		if (this.readyState >= FakeSocket.CLOSING) return
		this.readyState = FakeSocket.CLOSED
		this.dispatchEvent(new CloseEvent('close', { code, reason }))
	}
	drop() {
		this.readyState = FakeSocket.CLOSED
		this.dispatchEvent(new CloseEvent('close', { code: 1006 }))
	}
}

function Probe() {
	const { identified } = useHareAgent()
	return <span>{identified ? 'connected' : 'offline'}</span>
}

let root: Root | undefined
let host: HTMLElement | undefined
let queryClient: QueryClient | undefined

async function mount(delays: number[]) {
	FakeSocket.instances = []
	connect.calls.length = 0
	connect.delays = delays
	connect.next = 0
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
	root.render(
		<QueryClientProvider client={queryClient}>
			<HareAgentProvider agentId="agent-1" userId="user-1">
				<Probe />
			</HareAgentProvider>
		</QueryClientProvider>,
	)
	await expect.poll(() => FakeSocket.instances.length).toBe(1)
	await expect.poll(() => FakeSocket.instances[0]!.readyState).toBe(FakeSocket.OPEN)
	return queryClient
}

beforeEach(() => {
	vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
	root?.unmount()
	root = undefined
	host?.remove()
	host = undefined
	queryClient?.clear()
	queryClient = undefined
	FakeSocket.instances = []
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

test('a dropped socket requests one new token without the old one reconnecting', async () => {
	const random = vi.spyOn(Math, 'random').mockReturnValue(0)
	await mount([0, 1400, 20, 20])
	random.mockRestore()
	const first = FakeSocket.instances[0]!
	first.drop()
	// PartySocket would retry the old socket after its 1s minimum reconnection delay, before
	// the replacement token is minted. Closing the dropped socket must cancel that retry.
	await new Promise((resolve) => setTimeout(resolve, 1150))
	expect(FakeSocket.instances).toHaveLength(1)
	expect(connect.calls).toEqual(['token-1', 'token-2'])
	await expect.poll(() => FakeSocket.instances.length).toBe(2)
	await expect.poll(() => FakeSocket.instances[1]!.readyState).toBe(FakeSocket.OPEN)
	expect(connect.calls).toEqual(['token-1', 'token-2'])
	expect(FakeSocket.instances.map((socket) => socket.url)).toEqual([
		expect.stringContaining('hare_token=token-1'),
		expect.stringContaining('hare_token=token-2'),
	])
})

test('refreshing the token of an open socket replaces it once', async () => {
	const client = await mount([0, 20, 20, 20])
	await client.invalidateQueries({ queryKey: ['connect-token', 'agent-1'] })
	await expect.poll(() => FakeSocket.instances.length).toBe(2)
	await expect.poll(() => FakeSocket.instances[1]!.readyState).toBe(FakeSocket.OPEN)
	await new Promise((resolve) => setTimeout(resolve, 100))
	expect(FakeSocket.instances).toHaveLength(2)
	expect(connect.calls).toEqual(['token-1', 'token-2'])
	expect(FakeSocket.instances[0]!.readyState).toBe(FakeSocket.CLOSED)
})
