import { describe, expect, it } from 'vitest'
import { operations } from '../src/registry'

describe('core operation registry', () => {
	it('has unique operation names and non-empty summaries', () => {
		expect(operations.length).toBeGreaterThan(0)
		const names = new Set<string>()
		for (const op of operations) {
			expect(op.name.trim().length).toBeGreaterThan(0)
			expect(op.summary.trim().length).toBeGreaterThan(0)
			expect(names.has(op.name)).toBe(false)
			names.add(op.name)
		}
	})

	it('has unique HTTP method + path pairs and valid permission kinds', () => {
		const routes = new Set<string>()
		const validKinds = new Set(['public', 'user', 'org', 'platformAdmin'])

		for (const op of operations) {
			expect(validKinds.has(op.permission.kind)).toBe(true)
			expect(op.http.path.startsWith('/')).toBe(true)
			const routeKey = `${op.http.method} ${op.http.path}`
			expect(routes.has(routeKey)).toBe(false)
			routes.add(routeKey)
		}
	})
})
