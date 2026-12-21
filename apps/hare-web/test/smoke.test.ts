import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('hare-web', () => {
	it('server-renders the home page', async () => {
		const res = await exports.default.fetch('https://hare.test/')
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toContain('text/html')
		expect(await res.text()).toMatch(/<h1[^>]*>Hare<\/h1>/)
	})
})
