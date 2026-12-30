import type { CodeHighlighterPlugin } from '@streamdown/code'
import type { BundledLanguage, ThemedToken } from 'shiki'

export interface TokenizedCode {
	tokens: ThemedToken[][]
	fg: string
	bg: string
}

type HighlightResultShape = {
	bg?: string
	fg?: string
	tokens: ThemedToken[][]
}

type HighlightListener = (result: TokenizedCode) => void
type CodePluginLoader = () => Promise<CodeHighlighterPlugin>

// Reuse `@streamdown/code`'s JS-regex Shiki plugin singleton so Vite does not emit a second
// 300-grammar Shiki bundle + Oniguruma WASM alongside Streamdown's markdown code highlighter.
let sharedCodePluginPromise: Promise<CodeHighlighterPlugin> | null = null
let codePluginLoader: CodePluginLoader = () => import('@streamdown/code').then((m) => m.code)

const MAX_TOKEN_CACHE_ENTRIES = 200
// Bounded LRU token cache (Map preserves insertion order; delete+set promotes on hit)
const tokensCache = new Map<string, TokenizedCode>()
// Subscribers waiting on an async highlight for a given cache key
const subscribers = new Map<string, Set<HighlightListener>>()
// Keys whose highlight request is already in flight (prevents duplicate Shiki parses on burst mounts)
const inFlight = new Set<string>()

const hashCodeContent = (input: string): string => {
	let hash = 2_166_136_261
	for (let i = 0; i < input.length; i += 1) {
		hash = (Math.imul(hash, 16_777_619) + input.charCodeAt(i)) % 4_294_967_296
	}
	return Math.abs(hash).toString(36)
}

export const getTokensCacheKey = (code: string, language: BundledLanguage): string =>
	code.length <= 2048
		? `${language}:${code.length}:${code}`
		: `${language}:${code.length}:${hashCodeContent(code)}:${code.slice(0, 64)}:${code.slice(-64)}`

const setCachedTokens = (key: string, value: TokenizedCode): void => {
	if (tokensCache.has(key)) {
		tokensCache.delete(key)
	} else if (tokensCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
		const oldestKey = tokensCache.keys().next().value
		if (oldestKey !== undefined) {
			tokensCache.delete(oldestKey)
		}
	}
	tokensCache.set(key, value)
}

export const getCachedTokens = (code: string, language: BundledLanguage): TokenizedCode | null => {
	const key = getTokensCacheKey(code, language)
	const cached = tokensCache.get(key)
	if (!cached) return null
	// Promote on LRU hit
	tokensCache.delete(key)
	tokensCache.set(key, cached)
	return cached
}

const getSharedCodePlugin = (): Promise<CodeHighlighterPlugin> => {
	if (!sharedCodePluginPromise) {
		sharedCodePluginPromise = codePluginLoader()
	}
	return sharedCodePluginPromise
}

/** Create raw plain-text tokens for immediate render while Shiki loads asynchronously. */
export const createRawTokens = (code: string): TokenizedCode => ({
	bg: 'transparent',
	fg: 'inherit',
	tokens: code.split('\n').map((line) =>
		line === ''
			? []
			: [
					{
						color: 'inherit',
						content: line,
					} as ThemedToken,
				],
	),
})

const deliverTokens = (cacheKey: string, result: HighlightResultShape): void => {
	const tokenized: TokenizedCode = {
		bg: result.bg ?? 'transparent',
		fg: result.fg ?? 'inherit',
		tokens: result.tokens,
	}
	setCachedTokens(cacheKey, tokenized)
	inFlight.delete(cacheKey)
	const subs = subscribers.get(cacheKey)
	if (subs) {
		subscribers.delete(cacheKey)
		for (const sub of subs) {
			sub(tokenized)
		}
	}
}

const runAsyncHighlight = async (
	cacheKey: string,
	code: string,
	language: BundledLanguage,
): Promise<void> => {
	try {
		const plugin = await getSharedCodePlugin()
		const immediate = plugin.highlight(
			{
				code,
				language,
				themes: ['github-light', 'github-dark'],
			},
			(asyncResult) => deliverTokens(cacheKey, asyncResult as unknown as HighlightResultShape),
		)
		if (immediate) {
			deliverTokens(cacheKey, immediate as unknown as HighlightResultShape)
		}
	} catch (error) {
		console.error('Failed to highlight code:', error)
		inFlight.delete(cacheKey)
		subscribers.delete(cacheKey)
	}
}

/**
 * Synchronous cache lookup with deduplicated async Shiki highlight delivery.
 * Concurrent mounts requesting the same `(code, language)` share one in-flight parse.
 */
export const highlightCode = (
	code: string,
	language: BundledLanguage,
	onResult?: HighlightListener,
): TokenizedCode | null => {
	const cached = getCachedTokens(code, language)
	if (cached) {
		return cached
	}

	const cacheKey = getTokensCacheKey(code, language)
	if (onResult) {
		let subs = subscribers.get(cacheKey)
		if (!subs) {
			subs = new Set()
			subscribers.set(cacheKey, subs)
		}
		subs.add(onResult)
	}

	if (inFlight.has(cacheKey)) {
		return null
	}

	inFlight.add(cacheKey)
	void runAsyncHighlight(cacheKey, code, language)
	return null
}

/**
 * Subscribe to highlighted tokens, resolving immediately when the cache already has them.
 * This closes the render-to-effect race where another mount fills the cache before this effect runs.
 */
export const subscribeHighlight = (
	code: string,
	language: BundledLanguage,
	onResult: HighlightListener,
): (() => void) => {
	const cached = getCachedTokens(code, language)
	if (cached) {
		onResult(cached)
		return () => undefined
	}
	let cancelled = false
	highlightCode(code, language, (result) => {
		if (!cancelled) onResult(result)
	})
	return () => {
		cancelled = true
	}
}

/** Test-only hook to inject a stub highlighter and clear cached state between tests. */
export const configureCodeBlockHighlightForTests = (loader?: CodePluginLoader): void => {
	tokensCache.clear()
	subscribers.clear()
	inFlight.clear()
	sharedCodePluginPromise = null
	codePluginLoader = loader ?? (() => import('@streamdown/code').then((m) => m.code))
}
