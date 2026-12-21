import { exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { connectToken, ORIGIN } from './helpers'

describe('hare-agents', () => {
	it('answers unknown paths with 404', async () => {
		const res = await exports.default.fetch('https://hare-agents.test/nope')
		expect(res.status).toBe(404)
	})

	it('opens a HareChat socket and sends the agent identity', async () => {
		const name = 'agent-1.user-1'
		const res = await exports.default.fetch(
			`https://hare-agents.test/agents/hare-chat/${name}?hare_token=${await connectToken()}`,
			{ headers: { Upgrade: 'websocket', Origin: ORIGIN } },
		)
		expect(res.status).toBe(101)
		const ws = res.webSocket as WebSocket
		const frames: { type?: string; name?: string; agent?: string }[] = []
		ws.addEventListener('message', (e) => {
			frames.push(JSON.parse(e.data as string))
		})
		ws.accept()
		await vi.waitFor(() =>
			expect(frames).toContainEqual(
				expect.objectContaining({ type: 'cf_agent_identity', name, agent: 'hare-chat' }),
			),
		)
		ws.close()
	})
})
