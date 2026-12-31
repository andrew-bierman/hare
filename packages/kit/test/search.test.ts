import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, searchThread, snippet } from '../src/search'

describe('snippet', () => {
	it('returns the full collapsed text when it fits within the context window', () => {
		expect(snippet('Hello\n\t\u00a0 world   from   Hare', 'world')).toBe('Hello world from Hare')
	})

	it('adds leading and trailing ellipses around a long match window', () => {
		const prefix = 'a'.repeat(100)
		const suffix = 'b'.repeat(100)
		const result = snippet(`${prefix} deployment ${suffix}`, 'deployment')

		expect(result.startsWith('…')).toBe(true)
		expect(result.endsWith('…')).toBe(true)
		expect(result).toContain('deployment')
	})

	it('falls back to a stemmed word match when the full phrase is absent', () => {
		const prefix = 'x'.repeat(110)
		const result = snippet(`${prefix} configuring the webhook handler`, 'missing configure')

		expect(result.startsWith('…')).toBe(true)
		expect(result).toContain('configuring')
	})

	it('falls back to the start of content when neither phrase nor stem matches', () => {
		const content = 'start '.repeat(30)
		const result = snippet(content, 'zzzzzz')

		expect(result.startsWith('…')).toBe(false)
		expect(result.endsWith('…')).toBe(true)
		expect(result.startsWith('start ')).toBe(true)
	})
})

describe('searchThread', () => {
	it('validates query and limit inputs', async () => {
		const session = { search: vi.fn(() => Promise.resolve([])) }
		const store = { createdAt: vi.fn(() => undefined) }

		await expect(searchThread(session, store, '   ')).rejects.toThrow(
			'Enter something to search for',
		)
		await expect(searchThread(session, store, 123)).rejects.toThrow('Enter something to search for')
		await expect(searchThread(session, store, 'a'.repeat(201))).rejects.toThrow(
			'A search is at most 200 characters',
		)
		await expect(searchThread(session, store, 'ok', 0)).rejects.toThrow(
			`The limit must be a whole number from 1 to ${MAX_SEARCH_LIMIT}`,
		)
		await expect(searchThread(session, store, 'ok', MAX_SEARCH_LIMIT + 1)).rejects.toThrow(
			`The limit must be a whole number from 1 to ${MAX_SEARCH_LIMIT}`,
		)
		await expect(searchThread(session, store, 'ok', 1.5)).rejects.toThrow(
			`The limit must be a whole number from 1 to ${MAX_SEARCH_LIMIT}`,
		)
		expect(session.search).not.toHaveBeenCalled()
	})

	it('trims query, defaults limit, and enriches createdAt and snippet', async () => {
		const session = {
			search: vi.fn(() =>
				Promise.resolve([
					{ id: 'm1', role: 'user', content: 'Please check the   webhook   logs' },
					{ id: 'm2', role: 'assistant', content: 'Webhook delivery succeeded' },
				]),
			),
		}
		const store = {
			createdAt: vi.fn((id: string) => (id === 'm1' ? 1_700_000_000_000 : undefined)),
		}

		const matches = await searchThread(session, store, '  webhook  ', undefined)

		expect(session.search).toHaveBeenCalledWith('webhook', { limit: DEFAULT_SEARCH_LIMIT })
		expect(matches).toEqual([
			{
				id: 'm1',
				role: 'user',
				createdAt: 1_700_000_000_000,
				snippet: 'Please check the webhook logs',
			},
			{
				id: 'm2',
				role: 'assistant',
				createdAt: null,
				snippet: 'Webhook delivery succeeded',
			},
		])
	})

	it('handles already single-spaced messages and multi-word stemmed queries cleanly', async () => {
		const session = {
			search: vi.fn(() =>
				Promise.resolve([
					{ id: 'm1', role: 'assistant', content: 'Configured deployments are healthy now' },
				]),
			),
		}
		const store = { createdAt: vi.fn(() => 1_700_000_000_500) }
		const matches = await searchThread(session, store, 'configuring configuring', 5)
		expect(matches).toEqual([
			{
				id: 'm1',
				role: 'assistant',
				createdAt: 1_700_000_000_500,
				snippet: 'Configured deployments are healthy now',
			},
		])
	})
})
