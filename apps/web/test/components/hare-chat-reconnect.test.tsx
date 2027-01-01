import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { HareAgentProvider, useHareAgent } from '@/lib/hare-chat'

interface MintOutcome {
	delay?: number
	token?: string
	error?: string
}

const connect = vi.hoisted(() => ({
	calls: [] as number[],
	next: 0,
	outcome: (_index: number): MintOutcome => ({}),
}))

vi.mock('@/lib/connect', () => ({
	connectToken: async () => {
		const index = connect.next++
		connect.calls.push(index)
		const outcome = connect.outcome(index)
		await new Promise((resolve) => setTimeout(resolve, outcome.delay ?? 0))
		if (outcome.error) throw new Error(outcome.error)
		return { token: outcome.token ?? `token-${index + 1}` }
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

async function mount(
	outcome: (index: number) => MintOutcome,
	options: { appDefaults?: boolean } = {},
) {
	FakeSocket.instances = []
	connect.calls.length = 0
	connect.next = 0
	connect.outcome = outcome
	queryClient = new QueryClient({
		defaultOptions: {
			queries: options.appDefaults ? { staleTime: 30_000 } : { retry: false },
		},
	})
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

function fixedReconnectDelay() {
	return vi.spyOn(Math, 'random').mockReturnValue(0)
}

beforeEach(() => {
	vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(async () => {
	root?.unmount()
	root = undefined
	host?.remove()
	host = undefined
	await queryClient?.cancelQueries()
	queryClient?.clear()
	queryClient = undefined
	FakeSocket.instances = []
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

test('a dropped socket requests one new token and opens one replacement', async () => {
	const random = fixedReconnectDelay()
	await mount((index) => (index === 0 ? { token: 'token-1' } : { delay: 100, token: 'token-2' }))
	random.mockRestore()
	const first = FakeSocket.instances[0]!
	first.drop()
	await expect.poll(() => FakeSocket.instances.length).toBe(2)
	const replacement = FakeSocket.instances[1]!
	await expect.poll(() => replacement.readyState).toBe(FakeSocket.OPEN)
	await new Promise((resolve) => setTimeout(resolve, 150))
	expect(connect.calls).toHaveLength(2)
	expect(FakeSocket.instances).toHaveLength(2)
	expect(replacement.url).toContain('hare_token=token-2')
	expect(first.readyState).toBe(FakeSocket.CLOSED)
})

test('a slow token mint lets the old socket retry, then replaces it once', async () => {
	const random = fixedReconnectDelay()
	await mount((index) => {
		if (index === 0) return { token: 'token-1' }
		if (index === 1) return { delay: 1400, token: 'token-2' }
		return { delay: 20 }
	})
	random.mockRestore()
	const first = FakeSocket.instances[0]!
	first.drop()
	await expect.poll(() => FakeSocket.instances.length, { timeout: 2000 }).toBe(2)
	const retry = FakeSocket.instances[1]!
	expect(retry.url).toContain('hare_token=token-1')
	await expect.poll(() => retry.readyState).toBe(FakeSocket.OPEN)
	expect(connect.calls).toHaveLength(2)
	await expect.poll(() => FakeSocket.instances.length, { timeout: 2000 }).toBe(3)
	const replacement = FakeSocket.instances[2]!
	expect(replacement.url).toContain('hare_token=token-2')
	await expect.poll(() => replacement.readyState).toBe(FakeSocket.OPEN)
	await new Promise((resolve) => setTimeout(resolve, 150))
	expect(connect.calls).toHaveLength(2)
	expect(FakeSocket.instances).toHaveLength(3)
	expect(first.readyState).toBe(FakeSocket.CLOSED)
	expect(retry.readyState).toBe(FakeSocket.CLOSED)
})

test('the old socket comes back when the new token cannot be minted', async () => {
	const random = fixedReconnectDelay()
	await mount(
		(index) =>
			index === 0 ? { token: 'token-1' } : { delay: 10, error: 'connect-token unavailable' },
		{ appDefaults: true },
	)
	random.mockRestore()
	const first = FakeSocket.instances[0]!
	first.drop()
	await expect.poll(() => connect.calls.length).toBeGreaterThan(1)
	await expect.poll(() => FakeSocket.instances.length, { timeout: 3000 }).toBe(2)
	const retry = FakeSocket.instances[1]!
	expect(retry.url).toContain('hare_token=token-1')
	await expect.poll(() => retry.readyState).toBe(FakeSocket.OPEN)
	expect(first.readyState).toBe(FakeSocket.CLOSED)
	expect(FakeSocket.instances.every((socket) => socket.url.includes('hare_token=token-1'))).toBe(
		true,
	)
})

test('a close during a token mint does not cancel and restart it', async () => {
	const random = fixedReconnectDelay()
	await mount((index) => {
		if (index === 0) return { token: 'token-1' }
		if (index === 1) return { delay: 1400, token: 'token-2' }
		return { delay: 20 }
	})
	random.mockRestore()
	const first = FakeSocket.instances[0]!
	first.drop()
	await expect.poll(() => FakeSocket.instances.length, { timeout: 2000 }).toBe(2)
	const retry = FakeSocket.instances[1]!
	retry.drop()
	await expect.poll(() => FakeSocket.instances.length, { timeout: 2000 }).toBe(3)
	const replacement = FakeSocket.instances[2]!
	expect(replacement.url).toContain('hare_token=token-2')
	await expect.poll(() => replacement.readyState).toBe(FakeSocket.OPEN)
	await new Promise((resolve) => setTimeout(resolve, 150))
	expect(connect.calls).toHaveLength(2)
	expect(FakeSocket.instances).toHaveLength(3)
	expect(
		FakeSocket.instances.every(
			(socket) =>
				socket.url.includes('hare_token=token-1') || socket.url.includes('hare_token=token-2'),
		),
	).toBe(true)
})
