import { filterSkillsForSlashQuery } from '@hare/kit/browser'
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { toast } from 'sonner'
import type { StickToBottomContext } from 'use-stick-to-bottom'
import { useLocalStorage } from 'usehooks-ts'
import { agentSkillsQuery } from '@/lib/agent-skills'
import { registerDraftFlush } from '@/lib/app-version-client'
import { isSpeechSynthesisSupported } from '@/lib/browser-speech'
import { type ChatAnnouncementState, deriveNextChatAnnouncement } from '@/lib/chat-announcements'
import {
	type ConnectionStatus,
	messageText,
	queuedIdsFromFrame,
	recentWindow,
	shownMessages,
} from '@/lib/chat-view'
import { type CachedChatThread, loadCachedChatThread, saveCachedChatThread } from '@/lib/db'
import { type HareAgent, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'

const PAGE_SIZE = 50
const noopSubscribe = () => () => {}
const EMPTY_MESSAGES: readonly UIMessage[] = []
const EMPTY_MESSAGE_TIMES: Record<string, number> = {}
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export function useSocketErrorTracker(
	agent: HareAgent,
	connection: ConnectionStatus,
	errorMessage: string | undefined,
): boolean {
	// Bump an epoch whenever the socket is replaced (agent identity changes) or reconnects, so a
	// connection error recorded on the old socket is recognized as stale once the socket moved on.
	const [socketTracker, setSocketTracker] = useState<{
		agent: typeof agent
		connection: typeof connection
		epoch: number
		recordedError: { message: string; epoch: number } | null
	}>(() => ({
		agent,
		connection,
		epoch: 0,
		recordedError: errorMessage === undefined ? null : { message: errorMessage, epoch: 0 },
	}))
	let activeTracker = socketTracker
	if (
		socketTracker.agent !== agent ||
		socketTracker.connection !== connection ||
		(socketTracker.recordedError?.message ?? undefined) !== errorMessage
	) {
		let nextEpoch = socketTracker.epoch
		let socketReplacedThisRender = false
		if (socketTracker.agent !== agent) {
			nextEpoch += 1
			socketReplacedThisRender = true
		}
		if (connection === 'connected' && socketTracker.connection !== 'connected') {
			nextEpoch += 1
			socketReplacedThisRender = true
		}
		let nextRecordedError = socketTracker.recordedError
		if (errorMessage === undefined) {
			nextRecordedError = null
		} else if (nextRecordedError?.message !== errorMessage) {
			nextRecordedError = {
				message: errorMessage,
				epoch: nextEpoch - (socketReplacedThisRender ? 1 : 0),
			}
		}
		activeTracker = {
			agent,
			connection,
			epoch: nextEpoch,
			recordedError: nextRecordedError,
		}
		setSocketTracker(activeTracker)
	}
	return (
		errorMessage !== undefined &&
		activeTracker.recordedError !== null &&
		activeTracker.epoch > activeTracker.recordedError.epoch
	)
}

export function useFileDragOverlay(): boolean {
	const [isDraggingFiles, setIsDraggingFiles] = useState(false)
	const dragDepthRef = useRef(0)

	useEffect(() => {
		const hasFiles = (event: DragEvent) =>
			Array.from(event.dataTransfer?.types ?? []).includes('Files')
		const onDragEnter = (event: DragEvent) => {
			if (!hasFiles(event)) return
			dragDepthRef.current += 1
			setIsDraggingFiles(true)
		}
		const onDragLeave = (event: DragEvent) => {
			if (!hasFiles(event)) return
			dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
			if (dragDepthRef.current === 0) setIsDraggingFiles(false)
		}
		const onDrop = () => {
			dragDepthRef.current = 0
			setIsDraggingFiles(false)
		}
		document.addEventListener('dragenter', onDragEnter)
		document.addEventListener('dragleave', onDragLeave)
		document.addEventListener('drop', onDrop)
		return () => {
			document.removeEventListener('dragenter', onDragEnter)
			document.removeEventListener('dragleave', onDragLeave)
			document.removeEventListener('drop', onDrop)
		}
	}, [])

	return isDraggingFiles
}

export function useChatDraft(userId: string, agentId: string) {
	// The unsent message survives a reload, per member and agent: people can share a browser.
	const draftKey = `hare:draft:${userId}:${agentId}`
	const [input, setInput, clearInput] = useLocalStorage(draftKey, '')
	const inputRef = useRef(input)
	useEffect(() => {
		inputRef.current = input
	}, [input])
	useEffect(
		() =>
			registerDraftFlush(() => {
				if (inputRef.current) localStorage.setItem(draftKey, JSON.stringify(inputRef.current))
				else localStorage.removeItem(draftKey)
			}),
		[draftKey],
	)
	return { input, setInput, clearInput }
}

export function useChatThreadHistory({
	userId,
	agentId,
	agent,
	messages,
	connected,
	busy,
	conversation,
}: {
	userId: string
	agentId: string
	agent: HareAgent
	messages: readonly UIMessage[]
	connected: boolean
	busy: boolean
	conversation: React.RefObject<StickToBottomContext | null>
}) {
	const keepOffset = useRef<number | null>(null)
	const threadCacheKey = `${userId}:${agentId}`
	const [cachedEntry, setCachedEntry] = useState<{
		key: string
		thread: CachedChatThread | null
	} | null>(null)
	const cachedThread = cachedEntry?.key === threadCacheKey ? cachedEntry.thread : null
	useEffect(() => {
		let active = true
		void loadCachedChatThread(userId, agentId).then((thread) => {
			if (active) setCachedEntry({ key: threadCacheKey, thread })
		})
		return () => {
			active = false
		}
	}, [agentId, threadCacheKey, userId])

	const activeMessages = useMemo(
		() => (messages.length > 0 ? messages : (cachedThread?.messages ?? EMPTY_MESSAGES)),
		[messages, cachedThread],
	)
	const recent = useMemo(() => recentWindow(activeMessages), [activeMessages])
	const windowStart = messages.length > 0 ? recent[0]?.id : undefined
	const history = useInfiniteQuery({
		queryKey: ['hare-chat', agentId, 'getHistoryPage', windowStart],
		queryFn: ({ pageParam }) => agent.stub.getHistoryPage({ before: pageParam, limit: PAGE_SIZE }),
		initialPageParam: windowStart,
		getNextPageParam: (page) => page.nextBefore ?? undefined,
		enabled: false,
	})
	const { fetchNextPage, isFetching: isFetchingHistory } = history
	const older = useMemo(
		() => history.data?.pages.flatMap((page) => page.messages).reverse() ?? EMPTY_MESSAGES,
		[history.data],
	)
	const atStart = history.data !== undefined && !history.hasNextPage
	const shown = useMemo(
		() => shownMessages(activeMessages, recent, older),
		[activeMessages, recent, older],
	)

	useLayoutEffect(() => {
		const el = conversation.current?.scrollRef.current
		if (!el || keepOffset.current === null || !history.data) return
		el.scrollTop = el.scrollHeight - keepOffset.current
		keepOffset.current = null
	}, [history.data, conversation])

	const loadOlder = useCallback(async () => {
		if (!connected || !windowStart || isFetchingHistory || atStart) return
		const el = conversation.current?.scrollRef.current
		if (el) keepOffset.current = el.scrollHeight - el.scrollTop
		const result = await fetchNextPage({ cancelRefetch: false })
		if (result.isError) keepOffset.current = null
	}, [atStart, connected, conversation, fetchNextPage, isFetchingHistory, windowStart])

	const onReachTop = useEffectEvent(() => void loadOlder())
	useEffect(() => {
		const el = conversation.current?.scrollRef.current
		if (!el) return
		const onScroll = () => {
			if (el.scrollTop === 0) onReachTop()
		}
		el.addEventListener('scroll', onScroll, { passive: true })
		return () => el.removeEventListener('scroll', onScroll)
	}, [conversation])

	const hasLiveMessages = messages.length > 0
	const shownForTimes = useMemo(
		() => (hasLiveMessages ? shown : EMPTY_MESSAGES),
		[hasLiveMessages, shown],
	)
	const liveTimes = useMessageTimes(shownForTimes, busy)
	const times = useMemo(
		() => (cachedThread ? { ...cachedThread.times, ...liveTimes } : liveTimes),
		[cachedThread, liveTimes],
	)

	useEffect(() => {
		if (busy || messages.length === 0) return
		const timer = setTimeout(() => {
			void saveCachedChatThread(userId, agentId, { messages: [...messages], times })
		}, 500)
		return () => clearTimeout(timer)
	}, [agentId, busy, messages, times, userId])

	return { recent, shown, times, isFetchingHistory, atStart, loadOlder }
}

export function useChatSlashMenu({
	orgId,
	agentId,
	busy,
	input,
	setInput,
}: {
	orgId: string
	agentId: string
	busy: boolean
	input: string
	setInput: React.Dispatch<React.SetStateAction<string>>
}) {
	const queryClient = useQueryClient()
	const skillsQuery = useQuery(agentSkillsQuery(orgId, agentId, 'active'))
	const activeSkills = skillsQuery.data?.skills
	const wasBusy = useRef(busy)
	useEffect(() => {
		if (wasBusy.current && !busy && orgId) {
			void queryClient.invalidateQueries({ queryKey: ['agents', orgId, agentId, 'skills'] })
		}
		wasBusy.current = busy
	}, [agentId, busy, orgId, queryClient])
	const [slashDismissedInput, setSlashDismissedInput] = useState<string | null>(null)
	const [slashIndex, setSlashIndex] = useState(0)
	const slashMatches = useMemo(() => {
		if (slashDismissedInput === input || !activeSkills || activeSkills.length === 0) return []
		return filterSkillsForSlashQuery(activeSkills, input)?.matches ?? []
	}, [activeSkills, input, slashDismissedInput])
	const activeSlashIndex =
		slashMatches.length > 0 ? Math.min(slashIndex, slashMatches.length - 1) : 0
	const applySlashSkill = useCallback(
		(slug: string) => {
			setInput(`/${slug} `)
			setSlashDismissedInput(null)
			setSlashIndex(0)
		},
		[setInput],
	)
	return {
		slashMatches,
		activeSlashIndex,
		setSlashIndex,
		setSlashDismissedInput,
		applySlashSkill,
	}
}

export function useChatAnnouncements({
	agentName,
	isStreaming,
	last,
	visibleErrorText,
}: {
	agentName: string
	isStreaming: boolean
	last: UIMessage | undefined
	visibleErrorText: string | undefined
}) {
	const [announcement, setAnnouncement] = useState('')
	const announcementStateRef = useRef<ChatAnnouncementState>({
		streamingReplyId: null,
		shownError: undefined,
	})
	const streamingReplyId = isStreaming && last?.role === 'assistant' ? last.id : null
	const lastAssistantId = last?.role === 'assistant' ? last.id : null
	// deriveNextChatAnnouncement only consumes the completed reply text once streaming ends, so skip
	// scanning every text part on each streamed token chunk.
	const lastAssistantText = useMemo(
		() => (!isStreaming && last?.role === 'assistant' ? messageText(last) : null),
		[isStreaming, last],
	)
	useEffect(() => {
		const lastAssistantMessage =
			lastAssistantId !== null && lastAssistantText !== null
				? { id: lastAssistantId, text: lastAssistantText }
				: null
		const { announcement: nextAnnouncement, state } = deriveNextChatAnnouncement(
			announcementStateRef.current,
			{
				streamingReplyId,
				lastAssistantMessage,
				shownError: visibleErrorText,
				agentName,
			},
		)
		announcementStateRef.current = state
		if (nextAnnouncement) setAnnouncement(nextAnnouncement)
	}, [agentName, lastAssistantId, lastAssistantText, streamingReplyId, visibleErrorText])
	return announcement
}

export function useCancelQueuedMessage(agent: HareAgent) {
	const [isPending, setIsPending] = useState(false)
	const cancel = useCallback(
		async (messageId: string) => {
			setIsPending(true)
			try {
				const cancelled = await agent.stub.cancelQueued(messageId)
				if (!cancelled) toast.info('That message has already started')
			} catch (err) {
				toast.error(err instanceof Error ? err.message : 'Could not cancel queued message')
			} finally {
				setIsPending(false)
			}
		},
		[agent],
	)
	return { isPending, cancel }
}

export function useReadAloud() {
	const supported = useSyncExternalStore(noopSubscribe, isSpeechSynthesisSupported, () => false)
	const [speakingId, setSpeakingId] = useState<string | null>(null)
	const speakingIdRef = useRef<string | null>(null)
	const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null)

	const stop = useCallback(() => {
		if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
			window.speechSynthesis.cancel()
		}
		utteranceRef.current = null
		speakingIdRef.current = null
		setSpeakingId(null)
	}, [])

	const toggle = useCallback(
		(messageId: string, text: string) => {
			if (!supported) return
			if (speakingIdRef.current === messageId) {
				stop()
				return
			}
			const trimmed = text.trim()
			if (!trimmed) return
			window.speechSynthesis.cancel()
			const utterance = new SpeechSynthesisUtterance(trimmed)
			utterance.onend = () => {
				if (utteranceRef.current === utterance) {
					utteranceRef.current = null
					speakingIdRef.current = null
					setSpeakingId(null)
				}
			}
			utterance.onerror = () => {
				if (utteranceRef.current === utterance) {
					utteranceRef.current = null
					speakingIdRef.current = null
					setSpeakingId(null)
				}
			}
			utteranceRef.current = utterance
			speakingIdRef.current = messageId
			setSpeakingId(messageId)
			window.speechSynthesis.speak(utterance)
		},
		[supported, stop],
	)

	useEffect(() => stop, [stop])

	return { supported, speakingId, toggle, stop }
}

/** Ids of the messages waiting behind the reply in progress, as the agent's message frames name them. */
export function useQueuedMessageIds(agent: HareAgent) {
	const [ids, setIds] = useState<ReadonlySet<string>>(EMPTY_STRING_SET)
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const queued = queuedIdsFromFrame(event.data)
			if (!queued) return
			setIds((prev) => {
				if (prev.size === queued.length && queued.every((id) => prev.has(id))) return prev
				return queued.length === 0 ? EMPTY_STRING_SET : new Set(queued)
			})
		}
		agent.addEventListener('message', onMessage)
		return () => agent.removeEventListener('message', onMessage)
	}, [agent])
	return ids
}

/** When the shown messages were written, by id; refreshed whenever no reply is streaming. */
export function useMessageTimes(shown: readonly UIMessage[], busy: boolean) {
	const ids = useMemo(() => shown.map((m) => m.id), [shown])
	const { data = EMPTY_MESSAGE_TIMES } = useQuery({
		...callQuery(useHareAgent(), 'getMessageTimes', ids),
		enabled: !busy && ids.length > 0,
		staleTime: 0,
		placeholderData: keepPreviousData,
	})
	return data
}
