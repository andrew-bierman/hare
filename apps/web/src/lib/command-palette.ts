// Pure state, ordering, and keyboard-chord helpers for Hare's global command palette and quick-switcher.
import type { AgentRow } from '@/lib/db/types'

export const RECENT_AGENTS_STORAGE_KEY = 'hare:recent-agents:v1'
export const MAX_RECENT_AGENTS = 10
export const CHORD_TIMEOUT_MS = 800

export type SwitcherAgent = Pick<AgentRow, 'id' | 'name' | 'status' | 'modelId'>

export type OrderedSwitcherAgent<T extends SwitcherAgent = SwitcherAgent> = T & {
	isCurrent: boolean
	isRecent: boolean
}

export type NavigationDestination =
	| '/'
	| '/agents'
	| '/members'
	| '/provider-keys'
	| '/usage'
	| '/connected-apps'
	| '/account'
	| '/admin'

export interface KeyboardShortcutEntry {
	readonly keys: readonly string[]
	readonly label: string
	readonly description: string
}

export interface KeyboardShortcutGroup {
	readonly title: string
	readonly shortcuts: readonly KeyboardShortcutEntry[]
}

export const KEYBOARD_SHORTCUT_GROUPS: readonly KeyboardShortcutGroup[] = [
	{
		title: 'Global',
		shortcuts: [
			{
				keys: ['⌘', 'J'],
				label: 'Quick switch & commands',
				description: 'Jump to any agent, page, organization, or action',
			},
			{
				keys: ['⌘', '⇧', 'P'],
				label: 'Command palette',
				description: 'Alternate shortcut for quick switch & commands',
			},
			{
				keys: ['⌘', 'B'],
				label: 'Toggle sidebar',
				description: 'Expand or collapse the workspace sidebar',
			},
			{
				keys: ['⌘', 'S'],
				label: 'Save settings',
				description: 'Save unsaved changes in agent settings or memory',
			},
			{
				keys: ['?'],
				label: 'Keyboard shortcuts',
				description: 'Open or close this shortcuts reference',
			},
		],
	},
	{
		title: 'Navigation',
		shortcuts: [
			{ keys: ['G', 'H'], label: 'Go to Home', description: 'Open the home overview dashboard' },
			{ keys: ['G', 'A'], label: 'Go to Agents', description: 'View all workspace agents' },
			{ keys: ['G', 'M'], label: 'Go to Members', description: 'Manage organization members' },
			{ keys: ['G', 'U'], label: 'Go to Usage', description: 'Inspect spend and the ledger' },
			{
				keys: ['G', 'C'],
				label: 'Go to Connected apps',
				description: 'Manage connected MCP and OAuth apps',
			},
			{
				keys: ['G', 'O'],
				label: 'Switch organization',
				description: 'Open the organization switcher, then press 1-9 to jump to one',
			},
			{ keys: ['G', 'S'], label: 'Go to Account', description: 'Open account preferences' },
		],
	},
	{
		title: 'Chat',
		shortcuts: [
			{ keys: ['/'], label: 'Focus composer', description: 'Move focus to the message box' },
			{
				keys: ['⌘', 'K'],
				label: 'Search thread history',
				description: 'Full-text search across the active agent thread',
			},
			{
				keys: ['⌘', '.'],
				label: 'Configure agent',
				description: 'Open or close the agent configuration drawer',
			},
			{
				keys: ['Esc'],
				label: 'Stop reply',
				description: 'Stop the current streaming response',
			},
		],
	},
] as const

type RecentAgentStore = Record<string, string[]>

function readRecentStore(storage: Pick<Storage, 'getItem'> | null | undefined): RecentAgentStore {
	if (!storage) return {}
	try {
		const raw = storage.getItem(RECENT_AGENTS_STORAGE_KEY)
		if (!raw) return {}
		const parsed: unknown = JSON.parse(raw)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
		const out: RecentAgentStore = {}
		for (const [orgId, ids] of Object.entries(parsed as Record<string, unknown>)) {
			if (!Array.isArray(ids)) continue
			out[orgId] = ids
				.filter((id): id is string => typeof id === 'string' && id.length > 0)
				.slice(0, MAX_RECENT_AGENTS)
		}
		return out
	} catch {
		return {}
	}
}

/** Reads recently visited agent IDs for an organization (most recent first). */
export function readRecentAgentIds(
	orgId: string,
	storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
		? window.localStorage
		: null,
): string[] {
	if (!orgId) return []
	return readRecentStore(storage)[orgId] ?? []
}

/** Prepends `agentId` to the organization's recent agent list (deduplicated and bounded). */
export function recordRecentAgentId(
	orgId: string,
	agentId: string,
	storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = typeof window !== 'undefined'
		? window.localStorage
		: null,
): string[] {
	if (!orgId || !agentId) return []
	const store = readRecentStore(storage)
	const existing = store[orgId] ?? []
	const next = [agentId, ...existing.filter((id) => id !== agentId)].slice(0, MAX_RECENT_AGENTS)
	store[orgId] = next
	if (storage) {
		try {
			storage.setItem(RECENT_AGENTS_STORAGE_KEY, JSON.stringify(store))
		} catch {
			// Ignore storage quota or private-browsing errors.
		}
	}
	return next
}

/**
 * Orders agents for quick switching: current agent first, then recently visited agents in
 * MRU order, then remaining active agents alphabetically, then suspended agents alphabetically.
 */
export function orderAgentsForSwitcher<T extends SwitcherAgent>(
	agents: readonly T[],
	recentIds: readonly string[],
	activeAgentId: string | null,
): Array<OrderedSwitcherAgent<T>> {
	const recentRank = new Map<string, number>()
	recentIds.forEach((id, index) => {
		if (!recentRank.has(id)) recentRank.set(id, index)
	})

	return [...agents]
		.sort((a, b) => {
			const aCurrent = a.id === activeAgentId
			const bCurrent = b.id === activeAgentId
			if (aCurrent !== bCurrent) return aCurrent ? -1 : 1

			const aRank = recentRank.get(a.id)
			const bRank = recentRank.get(b.id)
			if (aRank !== undefined || bRank !== undefined) {
				if (aRank === undefined) return 1
				if (bRank === undefined) return -1
				if (aRank !== bRank) return aRank - bRank
			}

			const aPaused = a.status === 'suspended'
			const bPaused = b.status === 'suspended'
			if (aPaused !== bPaused) return aPaused ? 1 : -1

			return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
		})
		.map((agent) => ({
			...agent,
			isCurrent: agent.id === activeAgentId,
			isRecent: recentRank.has(agent.id),
		}))
}

/** Extracts the active agent ID from `/chat/:id`, `/settings/:id`, or `/workflows/:id`. */
export function extractRouteAgentId(pathname: string): string | null {
	const match = /^\/(?:chat|settings|workflows)\/([^/?#]+)/.exec(pathname)
	if (!match?.[1]) return null
	try {
		return decodeURIComponent(match[1])
	} catch {
		return match[1]
	}
}

/** Short display label for a provider-prefixed model identifier. */
export function compactModelLabel(modelId: string | null | undefined): string | null {
	if (!modelId) return null
	const trimmed = modelId.trim()
	if (!trimmed) return null
	return trimmed.split('/').at(-1) ?? trimmed
}

/** True when `target` is a text input, textarea, select, or contenteditable surface. */
export function isEditableEventTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false
	const element = target as {
		tagName?: unknown
		isContentEditable?: unknown
		getAttribute?: (name: string) => string | null
		closest?: (selector: string) => unknown
	}
	if (element.isContentEditable === true) return true
	if (typeof element.tagName === 'string') {
		const tag = element.tagName.toUpperCase()
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
	}
	if (typeof element.getAttribute === 'function' && element.getAttribute('role') === 'textbox') {
		return true
	}
	if (
		typeof element.closest === 'function' &&
		element.closest('[contenteditable="true"], [role="textbox"]')
	) {
		return true
	}
	return false
}

/** True when a modal dialog or alertdialog is currently open in the document. */
export function hasOpenModalDialog(
	root: Pick<ParentNode, 'querySelector'> | null | undefined = typeof document !== 'undefined'
		? document
		: null,
): boolean {
	if (!root) return false
	return Boolean(
		root.querySelector(
			'[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
		),
	)
}

/** Resolves the second key of a `g <key>` navigation chord into a workspace route. */
export function resolveNavigationChord(
	secondKey: string,
	isPlatformAdmin: boolean,
): NavigationDestination | null {
	switch (secondKey.toLowerCase()) {
		case 'h':
			return '/'
		case 'a':
			return '/agents'
		case 'm':
			return '/members'
		case 'u':
			return '/usage'
		case 'c':
			return '/connected-apps'
		case 's':
			return '/account'
		case 'd':
			return isPlatformAdmin ? '/admin' : null
		default:
			return null
	}
}
