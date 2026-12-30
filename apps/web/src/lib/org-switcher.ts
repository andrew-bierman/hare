// Pure helpers for the keyboard-first organization switcher: MRU ordering, digit hotkeys, and open-intent events.

export const RECENT_ORGS_STORAGE_KEY = 'hare:recent-orgs:v1'
export const MAX_RECENT_ORGS = 10
/** Window event the `g o` chord dispatches so the sidebar switcher opens itself. */
export const OPEN_ORG_SWITCHER_EVENT = 'hare:open-org-switcher'
/** Digit hotkeys cover the first nine organizations. */
export const MAX_ORG_HOTKEYS = 9

export interface SwitcherOrg {
	id: string
	name: string
}

export type OrderedSwitcherOrg<T extends SwitcherOrg = SwitcherOrg> = T & {
	isActive: boolean
	/** 1-9 hotkey, or null past the ninth org. */
	hotkey: number | null
}

export function readRecentOrgIds(storage: Pick<Storage, 'getItem'> | null | undefined): string[] {
	if (!storage) return []
	try {
		const parsed: unknown = JSON.parse(storage.getItem(RECENT_ORGS_STORAGE_KEY) ?? '[]')
		if (!Array.isArray(parsed)) return []
		return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0)
	} catch {
		return []
	}
}

/** Prepends `orgId` to the recent list (deduplicated, bounded) and persists it. */
export function recordRecentOrgId(
	orgId: string,
	storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
): string[] {
	if (!orgId) return readRecentOrgIds(storage)
	const next = [orgId, ...readRecentOrgIds(storage).filter((id) => id !== orgId)].slice(
		0,
		MAX_RECENT_ORGS,
	)
	try {
		storage?.setItem(RECENT_ORGS_STORAGE_KEY, JSON.stringify(next))
	} catch {
		// Ignore quota and private-browsing errors.
	}
	return next
}

/**
 * Orders orgs for switching: the active org first, then recently used orgs (MRU), then the rest
 * alphabetically. Each org gets a stable 1-9 hotkey from its position.
 */
export function orderOrgsForSwitcher<T extends SwitcherOrg>(
	orgs: readonly T[],
	recentIds: readonly string[],
	activeOrgId: string | null | undefined,
): Array<OrderedSwitcherOrg<T>> {
	const rank = new Map<string, number>()
	recentIds.forEach((id, index) => {
		if (!rank.has(id)) rank.set(id, index)
	})
	return [...orgs]
		.sort((a, b) => {
			const aActive = a.id === activeOrgId
			const bActive = b.id === activeOrgId
			if (aActive !== bActive) return aActive ? -1 : 1
			const aRank = rank.get(a.id)
			const bRank = rank.get(b.id)
			if (aRank !== undefined && bRank !== undefined) return aRank - bRank
			if (aRank !== undefined) return -1
			if (bRank !== undefined) return 1
			return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
		})
		.map((org, index) => ({
			...org,
			isActive: org.id === activeOrgId,
			hotkey: index < MAX_ORG_HOTKEYS ? index + 1 : null,
		}))
}

/** Resolves a pressed key to the org with that digit hotkey; ignores modified or non-digit keys. */
export function resolveOrgHotkey<T extends { hotkey: number | null }>(
	key: string,
	ordered: readonly T[],
): T | null {
	if (!/^[1-9]$/.test(key)) return null
	const hotkey = Number(key)
	return ordered.find((org) => org.hotkey === hotkey) ?? null
}
