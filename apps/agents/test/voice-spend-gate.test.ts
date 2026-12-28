// A call spends from its first second (speech-to-text is charged by the second), so it is gated like a turn.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { connect, definition, ledgerOf, seedAgent, seedBillingOrg } from './helpers'

/** Asks for a call, waits for the answer, hangs up, and returns the frames and what the org was charged. */
async function call(options: { balance: number; dailyCapUsd: number }) {
	const orgId = await seedBillingOrg({ balance: options.balance })
	await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
		.bind(orgId)
		.run()
	const agentId = await seedAgent(
		definition({ voice: { enabled: true }, limits: { dailyCapUsd: options.dailyCapUsd } }),
		'active',
		orgId,
	)
	const { ws, frames } = await connect(agentId)
	ws.send(JSON.stringify({ type: 'start_call', preferred_format: 'pcm16' }))
	const answered = () =>
		frames.some((f) => f.type === 'error' || (f.type === 'status' && f.status === 'listening'))
	await vi.waitFor(() => expect(answered()).toBe(true), { timeout: 15_000 })
	const started = frames.some((f) => f.type === 'status' && f.status === 'listening')
	ws.send(JSON.stringify({ type: 'end_call' }))
	if (started)
		await vi.waitFor(async () => expect((await ledgerOf(orgId)).charges).toHaveLength(1), {
			timeout: 5000,
		})
	ws.close()
	return { started, ...(await ledgerOf(orgId)) }
}

describe('voice call spend gate', () => {
	it('should start a call the organization can pay for', async () => {
		expect((await call({ balance: 1_000_000, dailyCapUsd: 5 })).started).toBe(true)
	})

	it('should refuse a call, and charge nothing, when the organization has no credit', async () => {
		const { started, charges, balance } = await call({ balance: 0, dailyCapUsd: 5 })
		expect({ started, charges, balance }).toEqual({ started: false, charges: [], balance: 0 })
	})

	it("should refuse a call, and charge nothing, once the agent's daily cap is reached", async () => {
		const { started, charges } = await call({ balance: 1_000_000, dailyCapUsd: 0 })
		expect({ started, charges }).toEqual({ started: false, charges: [] })
	})
})
