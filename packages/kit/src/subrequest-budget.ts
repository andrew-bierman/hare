/**
 * Per-turn / per-invocation outbound subrequest budget guard with reserved headroom.
 *
 * Cloudflare Workers limits subrequests per invocation: 10,000 by default on Workers Paid, configurable to
 * 10,000,000 with `limits.subrequests` (https://developers.cloudflare.com/workers/platform/limits/#subrequests).
 * Multi-tool, web-search, web-fetch, browser, and MCP turns consume subrequests against a bounded
 * budget while keeping `reserve` slots strictly for final LLM synthesis and turn accounting, so
 * runaway turns wind down gracefully instead of crashing with `Too many subrequests`.
 */

/**
 * Default total subrequest budget per turn: the Workers Paid default, which hare-agents needs anyway for
 * the Dynamic Workers its `worker_loaders` binding runs. Keep a lowered or raised `limits.subrequests` in
 * step with `HARE_SUBREQUEST_LIMIT`.
 */
export const DEFAULT_SUBREQUEST_LIMIT = 10_000

/** Default headroom reserved exclusively for turn finalization / final reply synthesis. */
export const DEFAULT_SUBREQUEST_RESERVE = 8

/** The most `limits.subrequests` can be set to. */
export const MAX_SUBREQUEST_LIMIT = 10_000_000

export type SubrequestKind =
	| 'llm'
	| 'web_search'
	| 'web_fetch'
	| 'mcp'
	| 'browser'
	| 'sub_agent'
	| 'code_execution'
	| 'http'
	| 'other'

export interface SubrequestBudgetOptions {
	/** Total subrequests allowed in this turn/invocation, including `reserve`. */
	limit?: number
	/** Headroom reserved for final synthesis / cleanup (`allowReserve: true` callers only). */
	reserve?: number
}

export interface SubrequestConsumeOptions {
	/** Number of subrequests this operation is expected to consume (default 1). */
	cost?: number
	/** Category for diagnostics and breakdown snapshots. */
	kind?: SubrequestKind
	/** Human-readable tool or call name for error messages. */
	label?: string
	/** Set true only for turn-finalizing work (final reply step, ledger charge, cleanup). */
	allowReserve?: boolean
}

export interface SubrequestBudgetSnapshot {
	used: number
	limit: number
	reserve: number
	/** Remaining budget for normal outbound work (excludes reserved headroom). */
	available: number
	/** Remaining budget including reserved headroom. */
	remainingTotal: number
	/** True when no regular (non-reserved) budget remains. */
	exhausted: boolean
	byKind: Partial<Record<SubrequestKind, number>>
}

/** Raised when an outbound call would exceed the turn's non-reserved (or total) subrequest budget. */
export class SubrequestBudgetError extends Error {
	override name = 'SubrequestBudgetError'
	readonly used: number
	readonly limit: number
	readonly reserve: number
	readonly requested: number
	readonly available: number
	readonly kind: SubrequestKind
	readonly label: string | undefined
	readonly allowReserve: boolean

	constructor(options: {
		used: number
		limit: number
		reserve: number
		requested: number
		kind: SubrequestKind
		label?: string
		allowReserve: boolean
	}) {
		const regularLimit = Math.max(0, options.limit - options.reserve)
		const available = options.allowReserve
			? Math.max(0, options.limit - options.used)
			: Math.max(0, regularLimit - options.used)
		const target = options.label ?? options.kind
		const scope = options.allowReserve
			? `${options.used}/${options.limit} total subrequests used`
			: `${options.used}/${regularLimit} outbound subrequests used (${options.reserve} reserved to finish the turn)`
		super(
			`Subrequest budget exhausted before ${target} (needs ${options.requested}, ${available} remaining; ${scope}). Stop calling external tools and write your final reply from the results already gathered.`,
		)
		this.used = options.used
		this.limit = options.limit
		this.reserve = options.reserve
		this.requested = options.requested
		this.available = available
		this.kind = options.kind
		this.label = options.label
		this.allowReserve = options.allowReserve
	}
}

export type SubrequestConsumeResult =
	| { ok: true; snapshot: SubrequestBudgetSnapshot }
	| { ok: false; error: SubrequestBudgetError; snapshot: SubrequestBudgetSnapshot }

/** Stateful per-turn / per-invocation outbound subrequest counter with reserved headroom. */
export class SubrequestBudget {
	readonly limit: number
	readonly reserve: number
	#used = 0
	#byKind: Partial<Record<SubrequestKind, number>> = {}

	constructor(options: SubrequestBudgetOptions = {}) {
		const rawLimit = Math.trunc(options.limit ?? DEFAULT_SUBREQUEST_LIMIT)
		const limit = Math.min(Math.max(rawLimit || DEFAULT_SUBREQUEST_LIMIT, 1), MAX_SUBREQUEST_LIMIT)
		const rawReserve =
			options.reserve === undefined ? DEFAULT_SUBREQUEST_RESERVE : Math.trunc(options.reserve)
		// Always leave at least 0 and at most `limit - 1` so regular work can run unless limit === 1.
		const reserve = Math.min(Math.max(rawReserve, 0), Math.max(0, limit - 1))
		this.limit = limit
		this.reserve = reserve
	}

	/** Subrequests consumed so far. */
	get used(): number {
		return this.#used
	}

	/** Subrequests available for regular outbound work (excluding reserved headroom). */
	available(): number {
		return Math.max(0, this.limit - this.reserve - this.#used)
	}

	/** Subrequests available including reserved headroom. */
	remainingTotal(): number {
		return Math.max(0, this.limit - this.#used)
	}

	/** True once the regular (non-reserved) budget is spent. */
	isExhausted(): boolean {
		return this.available() <= 0
	}

	/** Whether a call of `cost` fits within the regular (or reserved) ceiling. */
	canAfford(cost = 1, allowReserve = false): boolean {
		const normalized = Math.max(0, Math.trunc(cost))
		if (normalized === 0) return true
		const ceiling = allowReserve ? this.limit : this.limit - this.reserve
		return this.#used + normalized <= ceiling
	}

	/** Current counter state and per-kind breakdown. */
	snapshot(): SubrequestBudgetSnapshot {
		const available = this.available()
		return {
			used: this.#used,
			limit: this.limit,
			reserve: this.reserve,
			available,
			remainingTotal: this.remainingTotal(),
			exhausted: available <= 0,
			byKind: { ...this.#byKind },
		}
	}

	/** Non-throwing variant of `consume`. */
	tryConsume(options: SubrequestConsumeOptions = {}): SubrequestConsumeResult {
		const cost = Math.max(0, Math.trunc(options.cost ?? 1))
		const kind = options.kind ?? 'other'
		const allowReserve = options.allowReserve ?? false
		if (cost === 0) return { ok: true, snapshot: this.snapshot() }
		const ceiling = allowReserve ? this.limit : this.limit - this.reserve
		if (this.#used + cost > ceiling) {
			return {
				ok: false,
				error: new SubrequestBudgetError({
					used: this.#used,
					limit: this.limit,
					reserve: this.reserve,
					requested: cost,
					kind,
					label: options.label,
					allowReserve,
				}),
				snapshot: this.snapshot(),
			}
		}
		this.#used += cost
		this.#byKind[kind] = (this.#byKind[kind] ?? 0) + cost
		return { ok: true, snapshot: this.snapshot() }
	}

	/** Consumes `cost` subrequests or throws `SubrequestBudgetError` before the outbound call runs. */
	consume(options: SubrequestConsumeOptions = {}): SubrequestBudgetSnapshot {
		const result = this.tryConsume(options)
		if (!result.ok) throw result.error
		return result.snapshot
	}

	/** Wraps a `fetch` implementation so every outbound HTTP call checks and debits this budget. */
	wrapFetch(
		fetchFn: typeof fetch = fetch,
		options: { kind?: SubrequestKind; label?: string; allowReserve?: boolean } = {},
	): typeof fetch {
		return (async (input: RequestInfo | URL, init?: RequestInit) => {
			this.consume({
				cost: 1,
				kind: options.kind ?? 'http',
				label:
					options.label ??
					(typeof input === 'string' ? input : input instanceof URL ? input.hostname : input.url),
				allowReserve: options.allowReserve ?? false,
			})
			return fetchFn(input, init)
		}) as typeof fetch
	}
}

export function createSubrequestBudget(options?: SubrequestBudgetOptions): SubrequestBudget {
	return new SubrequestBudget(options)
}

/** Parses optional env overrides (`HARE_SUBREQUEST_LIMIT`, `HARE_SUBREQUEST_RESERVE`). */
export function parseSubrequestBudgetConfig(env: {
	HARE_SUBREQUEST_LIMIT?: string
	HARE_SUBREQUEST_RESERVE?: string
}): Required<SubrequestBudgetOptions> {
	// Only whole non-negative numbers count, so a mistyped value falls back instead of parsing as its prefix.
	const parseBounded = (raw: string | undefined, fallback: number, min: number, max: number) => {
		const bounded = Math.min(Math.max(fallback, min), max)
		const trimmed = raw?.trim()
		if (!trimmed || !/^\d+$/.test(trimmed)) return bounded
		const parsed = Number.parseInt(trimmed, 10)
		if (parsed < min) return bounded
		return Math.min(parsed, max)
	}
	const limit = parseBounded(
		env.HARE_SUBREQUEST_LIMIT,
		DEFAULT_SUBREQUEST_LIMIT,
		1,
		MAX_SUBREQUEST_LIMIT,
	)
	// The default reserve is bounded too: a limit lowered below it must not keep a reserve above the limit.
	const reserve = parseBounded(
		env.HARE_SUBREQUEST_RESERVE,
		DEFAULT_SUBREQUEST_RESERVE,
		0,
		Math.max(0, limit - 1),
	)
	return { limit, reserve }
}

const LOCAL_TOOL_NAMES = new Set(['tool_status', 'tool_cancel'])

/**
 * Conservative outbound subrequest cost for a tool call, or `null` for purely local in-DO tools
 * (like `read_tool_output`, `search_history`, `search_tools`, `tool_status`, `tool_cancel`,
 * reminders, workspace files, and skills) that do not call external networks.
 */
export function toolSubrequestCost(options: {
	toolName: string
	isMcp?: boolean
}): { cost: number; kind: SubrequestKind } | null {
	const { toolName, isMcp = false } = options
	if (!isMcp && LOCAL_TOOL_NAMES.has(toolName)) return null
	if (toolName === 'web_search') return { cost: 2, kind: 'web_search' }
	if (toolName === 'web_fetch') return { cost: 2, kind: 'web_fetch' }
	if (toolName === 'browser') return { cost: 3, kind: 'browser' }
	if (isMcp || toolName.startsWith('tool_')) return { cost: 2, kind: 'mcp' }
	if (toolName === 'delegate') return { cost: 2, kind: 'sub_agent' }
	return null
}
