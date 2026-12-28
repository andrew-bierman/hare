import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('GET /privacy', () => {
	it('serves the public AI data-sharing privacy page without a session', async () => {
		const res = await exports.default.fetch('https://hare.test/privacy', { redirect: 'manual' })
		expect(res.status).toBe(200)
		const html = await res.text()
		expect(html).toContain('Privacy &amp; AI data sharing')
		expect(html).toContain('Chat messages')
		expect(html).toContain('Voice audio')
		expect(html).toContain('Conversation context and tool data')
		expect(html).toContain('third-party AI providers')
		expect(html).toContain('terms of service and privacy policies')
	})
})
