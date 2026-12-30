import type { PluginConfig } from 'streamdown'
import { useEffect, useSyncExternalStore } from 'react'

export interface NeededStreamdownPlugins {
	cjk: boolean
	code: boolean
	math: boolean
	mermaid: boolean
}

const MERMAID_FENCE_RE = /(?:`{3,}|~{3,})[ \t]*mermaid\b/i
const MATH_FENCE_RE = /(?:`{3,}|~{3,})[ \t]*math\b/i
// Covers CJK Symbols/Punctuation, Hiragana, Katakana, Unified Ideographs, and Halfwidth/Fullwidth Forms.
const CJK_CHAR_RE = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uFF00-\uFFEF]/

/**
 * Fast capability scan over markdown text so heavy plugins (KaTeX ~265 KB, Mermaid ~2 MB,
 * Shiki syntax highlighter, CJK autolink transforms) are fetched only when a message uses them.
 *
 * Note: `@streamdown/math` defaults to `singleDollarTextMath: false`, so math syntax is either
 * `$$...$$` (inline/block double-dollar) or a ```` ```math ```` / `~~~math` fenced block.
 */
export function detectNeededStreamdownPlugins(markdown: string): NeededStreamdownPlugins {
	if (!markdown) {
		return { cjk: false, code: false, math: false, mermaid: false }
	}
	const hasBacktickFence = markdown.includes('```')
	const hasTildeFence = markdown.includes('~~~')
	const hasAnyFence = hasBacktickFence || hasTildeFence
	return {
		code: hasAnyFence,
		mermaid: hasAnyFence && MERMAID_FENCE_RE.test(markdown),
		math: markdown.includes('$$') || (hasAnyFence && MATH_FENCE_RE.test(markdown)),
		cjk: CJK_CHAR_RE.test(markdown),
	}
}

type PluginKey = keyof NeededStreamdownPlugins

let currentSnapshot: PluginConfig = {}
const inflight = new Map<PluginKey, Promise<void>>()
const listeners = new Set<() => void>()

function emitChange() {
	for (const listener of listeners) listener()
}

export function subscribeStreamdownPlugins(listener: () => void): () => void {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

export function getLoadedStreamdownPlugins(): PluginConfig {
	return currentSnapshot
}

function loadPlugin(key: PluginKey): Promise<void> {
	const existing = inflight.get(key)
	if (existing) return existing

	const promise = (async () => {
		switch (key) {
			case 'cjk': {
				const { cjk } = await import('@streamdown/cjk')
				if (!currentSnapshot.cjk) {
					currentSnapshot = { ...currentSnapshot, cjk }
					emitChange()
				}
				break
			}
			case 'code': {
				const { code } = await import('@streamdown/code')
				if (!currentSnapshot.code) {
					currentSnapshot = { ...currentSnapshot, code }
					emitChange()
				}
				break
			}
			case 'math': {
				const { math } = await import('@streamdown/math')
				if (!currentSnapshot.math) {
					currentSnapshot = { ...currentSnapshot, math }
					emitChange()
				}
				break
			}
			case 'mermaid': {
				const { mermaid } = await import('@streamdown/mermaid')
				if (!currentSnapshot.mermaid) {
					currentSnapshot = { ...currentSnapshot, mermaid }
					emitChange()
				}
				break
			}
		}
	})()
		.catch((error: unknown) => {
			console.error(`Failed to lazy-load Streamdown ${key} plugin`, error)
		})
		.finally(() => {
			inflight.delete(key)
		})

	inflight.set(key, promise)
	return promise
}

export function ensureStreamdownPlugins(needed: NeededStreamdownPlugins): Promise<void[]> {
	const tasks: Promise<void>[] = []
	if (needed.cjk && !currentSnapshot.cjk) tasks.push(loadPlugin('cjk'))
	if (needed.code && !currentSnapshot.code) tasks.push(loadPlugin('code'))
	if (needed.math && !currentSnapshot.math) tasks.push(loadPlugin('math'))
	if (needed.mermaid && !currentSnapshot.mermaid) tasks.push(loadPlugin('mermaid'))
	return Promise.all(tasks)
}

/** Resets loaded plugins between isolated unit tests. */
export function resetStreamdownPluginsForTests() {
	currentSnapshot = {}
	inflight.clear()
}

export function useStreamdownPlugins(markdown: string | undefined): PluginConfig {
	const snapshot = useSyncExternalStore(
		subscribeStreamdownPlugins,
		getLoadedStreamdownPlugins,
		getLoadedStreamdownPlugins,
	)

	useEffect(() => {
		if (!markdown) return
		const needed = detectNeededStreamdownPlugins(markdown)
		if (
			(needed.cjk && !snapshot.cjk) ||
			(needed.code && !snapshot.code) ||
			(needed.math && !snapshot.math) ||
			(needed.mermaid && !snapshot.mermaid)
		) {
			void ensureStreamdownPlugins(needed)
		}
	}, [markdown, snapshot])

	return snapshot
}
