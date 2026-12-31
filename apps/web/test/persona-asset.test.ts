import { describe, expect, it } from 'vitest'
import { servePersonaAsset } from '../src/lib/persona-asset'

describe('persona asset', () => {
	it('serves the file from the bucket with a long cache', async () => {
		const keys: string[] = []
		const bucket = {
			get: async (key: string) => {
				keys.push(key)
				return { body: 'RIVE', httpEtag: '"abc"' }
			},
		} as unknown as R2Bucket
		const response = await servePersonaAsset(bucket)
		expect(keys).toEqual(['persona/obsidian-2.0.riv'])
		expect(response.headers.get('cache-control')).toContain('immutable')
		expect(await response.text()).toBe('RIVE')
	})

	it('answers 404 without the file', async () => {
		expect((await servePersonaAsset(undefined)).status).toBe(404)
	})
})
