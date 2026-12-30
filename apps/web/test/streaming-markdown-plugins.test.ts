import { beforeEach, describe, expect, it } from 'vitest'
import {
	detectMissingStreamdownPlugins,
	detectNeededStreamdownPlugins,
	ensureStreamdownPlugins,
	getLoadedStreamdownPlugins,
	resetStreamdownPluginsForTests,
	subscribeStreamdownPlugins,
} from '../src/lib/streamdown-plugins'

describe('streamdown lazy plugin detection & store', () => {
	beforeEach(() => {
		resetStreamdownPluginsForTests()
	})

	it('requests zero plugins for plain English markdown and currency amounts', () => {
		expect(detectNeededStreamdownPlugins('')).toEqual({
			cjk: false,
			code: false,
			math: false,
			mermaid: false,
		})
		expect(
			detectNeededStreamdownPlugins(
				'Total spend today was **$12.50** across 3 turns with `inlineCode()` and [a link](https://example.com).',
			),
		).toEqual({
			cjk: false,
			code: false,
			math: false,
			mermaid: false,
		})
	})

	it('detects fenced code blocks (backticks and tildes) without triggering math or mermaid', () => {
		expect(detectNeededStreamdownPlugins('```ts\nconst x = 1\n```')).toEqual({
			cjk: false,
			code: true,
			math: false,
			mermaid: false,
		})
		expect(detectNeededStreamdownPlugins('~~~json\n{"ok":true}\n~~~')).toEqual({
			cjk: false,
			code: true,
			math: false,
			mermaid: false,
		})
	})

	it('detects mermaid fenced diagrams', () => {
		const detected = detectNeededStreamdownPlugins('```mermaid\ngraph TD\n  A --> B\n```')
		expect(detected.mermaid).toBe(true)
		expect(detected.code).toBe(true)
		expect(detected.math).toBe(false)
	})

	it('detects double-dollar TeX math and fenced math blocks', () => {
		expect(detectNeededStreamdownPlugins('Euler identity: $$e^{i\\pi} + 1 = 0$$').math).toBe(true)
		expect(detectNeededStreamdownPlugins('```math\n\\sum_{i=1}^n i\n```').math).toBe(true)
	})

	it('detects CJK text and fullwidth punctuation', () => {
		expect(detectNeededStreamdownPlugins('詳しくは https://example.com。').cjk).toBe(true)
		expect(detectNeededStreamdownPlugins('中文测试').cjk).toBe(true)
	})

	it('loads requested plugins once and preserves referential snapshot stability', async () => {
		const initial = getLoadedStreamdownPlugins()
		expect(initial).toEqual({})

		let notifications = 0
		const unsubscribe = subscribeStreamdownPlugins(() => {
			notifications += 1
		})
		try {
			await ensureStreamdownPlugins({ cjk: true, code: true, math: false, mermaid: false })
			const afterLoad = getLoadedStreamdownPlugins()
			expect(afterLoad.cjk).toBeDefined()
			expect(afterLoad.code).toBeDefined()
			expect(afterLoad.math).toBeUndefined()
			expect(afterLoad.mermaid).toBeUndefined()
			expect(notifications).toBe(2)

			// Calling again with already-loaded capabilities keeps the exact same object reference.
			await ensureStreamdownPlugins({ cjk: true, code: true, math: false, mermaid: false })
			expect(getLoadedStreamdownPlugins()).toBe(afterLoad)
			expect(notifications).toBe(2)
		} finally {
			unsubscribe()
		}
	})

	it('skips scanning already-loaded capabilities in detectMissingStreamdownPlugins', async () => {
		const richMarkdown = '```mermaid\ngraph TD\n```\n$$x^2$$\n中文'
		expect(detectMissingStreamdownPlugins(richMarkdown, {})).toEqual({
			cjk: true,
			code: true,
			math: true,
			mermaid: true,
		})

		await ensureStreamdownPlugins({ cjk: false, code: true, math: true, mermaid: false })
		const partial = getLoadedStreamdownPlugins()
		expect(detectMissingStreamdownPlugins(richMarkdown, partial)).toEqual({
			cjk: true,
			code: false,
			math: false,
			mermaid: true,
		})

		await ensureStreamdownPlugins({ cjk: true, code: true, math: true, mermaid: true })
		expect(detectMissingStreamdownPlugins(richMarkdown, getLoadedStreamdownPlugins())).toBeNull()
	})
})
