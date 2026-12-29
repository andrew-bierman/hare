import { describe, expect, it } from 'vitest'
import { HareMcpSecretStateStore, redactMcpSecrets, type SqlExec } from '../src/mcp'

describe('HareMcpSecretStateStore & redactMcpSecrets', () => {
	it('stores, updates, and clears secret fingerprints and redacts secret values', () => {
		const rows = new Map<string, string>()
		const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?')
			if (query.includes('CREATE TABLE')) return []
			if (query.includes('SELECT fingerprint')) {
				const fp = rows.get(values[0] as string)
				return fp ? [{ fingerprint: fp }] : []
			}
			if (query.includes('INSERT INTO hare_mcp_secret_state')) {
				rows.set(values[0] as string, values[1] as string)
				return []
			}
			if (query.includes('DELETE FROM hare_mcp_secret_state')) {
				rows.delete(values[0] as string)
				return []
			}
			return []
		}) as SqlExec

		const store = new HareMcpSecretStateStore(sql)
		expect(store.get('srv-1')).toBeNull()
		store.set('srv-1', 'fp-1')
		expect(store.get('srv-1')).toBe('fp-1')
		store.set('srv-1', 'fp-2')
		expect(store.get('srv-1')).toBe('fp-2')
		store.clear('srv-1')
		expect(store.get('srv-1')).toBeNull()

		expect(redactMcpSecrets(new Error('bad token sk-secret-123 here'), ['sk-secret-123', ''])).toBe(
			'bad token [redacted] here',
		)
	})
})
