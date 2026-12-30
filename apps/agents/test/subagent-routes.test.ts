import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
	connect,
	connectToken,
	definition,
	done,
	ORIGIN,
	seedAgent,
	seedMember,
	seedOrg,
	sendChat,
} from './helpers'
import { TOOL_CALL_PREFIX } from './stub'

async function sub(options: { agentId: string; child: string; upgrade?: boolean }) {
	const { agentId, child, upgrade } = options
	const name = connectInstanceName(agentId, 'user-1')
	const token = await connectToken({ aid: agentId, do: name })
	return exports.default.fetch(
		`https://hare-agents.test/agents/hare-chat/${name}/sub/hare-chat/${encodeURIComponent(child)}?hare_token=${token}`,
		upgrade ? { headers: { Upgrade: 'websocket', Origin: ORIGIN } } : undefined,
	)
}

describe('sub-agent routes', () => {
	beforeAll(async () => {
		await seedOrg()
		await seedMember({ orgId: 'org-1', userId: 'user-2', role: 'member' })
	})

	it('refuses a child name this instance never started', async () => {
		const agentId = await seedAgent(definition())
		const child = connectInstanceName(agentId, 'user-2')

		expect((await sub({ agentId, child })).status).toBe(403)

		const ws = (await sub({ agentId, child, upgrade: true })).webSocket as WebSocket
		const closed = new Promise<number>((resolve) =>
			ws.addEventListener('close', (event) => resolve(event.code)),
		)
		ws.accept()
		expect(await closed).toBe(4403)
	})

	it('lets the member reach a run their instance started', async () => {
		const childId = await seedAgent(definition({ name: 'Helper' }))
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', childId).run()
		const agentId = await seedAgent(
			definition({ subAgents: { agents: [{ agentId: childId, mode: 'wait' }] } }),
		)
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(
			ws,
			`${TOOL_CALL_PREFIX}delegate:{"worker":"helper","tasks":["hi"]}`,
		)
		await done(frames, request)
		const runId = await vi.waitFor(() => {
			const found = JSON.stringify(frames).match(/"runId":"([^"]+)"/)?.[1]
			expect(found).toBeDefined()
			return found!
		})
		ws.close()

		const res = await sub({ agentId, child: runId, upgrade: true })
		expect(res.status).toBe(101)
		const child = res.webSocket as WebSocket
		const first = new Promise<string>((resolve) => {
			child.addEventListener('message', () => resolve('message'), { once: true })
			child.addEventListener('close', () => resolve('closed'), { once: true })
		})
		child.accept()
		expect(await first).toBe('message')
		child.close()
	})
})
