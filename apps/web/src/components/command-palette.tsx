// Global command palette provider, navigation chords, and lazy on-demand dialogs.
import { useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import {
	createContext,
	lazy,
	Suspense,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import { useSidebar } from '@/components/ui/sidebar'
import { agentsQuery } from '@/lib/agent-queries'
import {
	CHORD_TIMEOUT_MS,
	extractRouteAgentId,
	hasOpenModalDialog,
	isEditableEventTarget,
	recordRecentAgentId,
	resolveNavigationChord,
} from '@/lib/command-palette'
import { OPEN_ORG_SWITCHER_EVENT } from '@/lib/org-switcher'

const loadCommandPaletteDialog = () =>
	import('@/components/command-palette-dialog').then((m) => ({ default: m.CommandPaletteDialog }))
const CommandPaletteDialog = lazy(loadCommandPaletteDialog)

const loadKeyboardShortcutsDialog = () =>
	import('@/components/keyboard-shortcuts-dialog').then((m) => ({
		default: m.KeyboardShortcutsDialog,
	}))
const KeyboardShortcutsDialog = lazy(loadKeyboardShortcutsDialog)

interface CommandPaletteContextValue {
	openCommandPalette: () => void
	openShortcutsDialog: () => void
	preloadCommandPalette: () => void
}

const CommandPaletteContext = createContext<CommandPaletteContextValue>({
	openCommandPalette: () => undefined,
	openShortcutsDialog: () => undefined,
	preloadCommandPalette: () => undefined,
})

export function useCommandPalette(): CommandPaletteContextValue {
	return useContext(CommandPaletteContext)
}

export function CommandPaletteProvider({
	orgId,
	isPlatformAdmin,
	children,
}: {
	orgId: string
	isPlatformAdmin: boolean
	children: React.ReactNode
}) {
	const queryClient = useQueryClient()
	const navigate = useNavigate()
	const pathname = useLocation({ select: (location) => location.pathname })
	const { isMobile, setOpenMobile } = useSidebar()
	const [paletteOpen, setPaletteOpen] = useState(false)
	const [shortcutsOpen, setShortcutsOpen] = useState(false)
	const pendingChordTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const chordArmed = useRef(false)

	const routeAgentId = useMemo(() => extractRouteAgentId(pathname), [pathname])

	useEffect(() => {
		if (!orgId || !routeAgentId) return
		recordRecentAgentId(orgId, routeAgentId)
	}, [orgId, routeAgentId])

	const clearChord = useCallback(() => {
		chordArmed.current = false
		if (pendingChordTimer.current !== null) {
			clearTimeout(pendingChordTimer.current)
			pendingChordTimer.current = null
		}
	}, [])

	const preloadCommandPalette = useCallback(() => {
		void loadCommandPaletteDialog()
		if (orgId) void queryClient.prefetchQuery(agentsQuery(orgId))
	}, [orgId, queryClient])

	const openCommandPalette = useCallback(() => {
		clearChord()
		if (isMobile) setOpenMobile(false)
		setShortcutsOpen(false)
		setPaletteOpen(true)
	}, [clearChord, isMobile, setOpenMobile])

	const openShortcutsDialog = useCallback(() => {
		clearChord()
		if (isMobile) setOpenMobile(false)
		setPaletteOpen(false)
		setShortcutsOpen(true)
	}, [clearChord, isMobile, setOpenMobile])

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return

			const lowerKey = event.key.toLowerCase()
			const isPaletteShortcut =
				(event.metaKey || event.ctrlKey) &&
				!event.altKey &&
				((lowerKey === 'j' && !event.shiftKey) || (lowerKey === 'p' && event.shiftKey))

			if (isPaletteShortcut) {
				event.preventDefault()
				clearChord()
				setShortcutsOpen(false)
				setPaletteOpen((prev) => !prev)
				return
			}

			if (event.metaKey || event.ctrlKey || event.altKey) {
				if (chordArmed.current) clearChord()
				return
			}

			if (isEditableEventTarget(event.target)) {
				if (chordArmed.current) clearChord()
				return
			}

			if (event.key === '?' && !paletteOpen) {
				if (!shortcutsOpen && hasOpenModalDialog()) return
				event.preventDefault()
				clearChord()
				setShortcutsOpen((prev) => !prev)
				return
			}

			if (paletteOpen || shortcutsOpen || hasOpenModalDialog()) {
				if (chordArmed.current) clearChord()
				return
			}

			if (chordArmed.current) {
				clearChord()
				if (event.key.toLowerCase() === 'o') {
					event.preventDefault()
					if (isMobile) setOpenMobile(true)
					window.dispatchEvent(new Event(OPEN_ORG_SWITCHER_EVENT))
					return
				}
				const destination = resolveNavigationChord(event.key, isPlatformAdmin)
				if (destination) {
					event.preventDefault()
					void navigate({ to: destination })
				}
				return
			}

			if (lowerKey === 'g' && !event.shiftKey) {
				chordArmed.current = true
				pendingChordTimer.current = setTimeout(() => {
					chordArmed.current = false
					pendingChordTimer.current = null
				}, CHORD_TIMEOUT_MS)
			}
		}

		window.addEventListener('keydown', onKeyDown)
		return () => {
			window.removeEventListener('keydown', onKeyDown)
			clearChord()
		}
	}, [clearChord, isMobile, isPlatformAdmin, navigate, paletteOpen, setOpenMobile, shortcutsOpen])

	const contextValue = useMemo<CommandPaletteContextValue>(
		() => ({ openCommandPalette, openShortcutsDialog, preloadCommandPalette }),
		[openCommandPalette, openShortcutsDialog, preloadCommandPalette],
	)

	return (
		<CommandPaletteContext.Provider value={contextValue}>
			{children}
			{paletteOpen ? (
				<Suspense fallback={null}>
					<CommandPaletteDialog
						open={paletteOpen}
						onOpenChange={setPaletteOpen}
						orgId={orgId}
						isPlatformAdmin={isPlatformAdmin}
						pathname={pathname}
						routeAgentId={routeAgentId}
						onOpenShortcuts={openShortcutsDialog}
					/>
				</Suspense>
			) : null}
			{shortcutsOpen ? (
				<Suspense fallback={null}>
					<KeyboardShortcutsDialog
						open={shortcutsOpen}
						onOpenChange={setShortcutsOpen}
						isPlatformAdmin={isPlatformAdmin}
					/>
				</Suspense>
			) : null}
		</CommandPaletteContext.Provider>
	)
}
