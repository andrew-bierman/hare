'use client'

import {
	PauseIcon,
	PlayIcon,
	RotateCcwIcon,
	RotateCwIcon,
	Volume2Icon,
	VolumeXIcon,
} from 'lucide-react'
import {
	type ComponentProps,
	createContext,
	type KeyboardEvent,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { cn } from '@/lib/utils'

export const AUDIO_PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75] as const

export function nextAudioPlaybackRate(current: number): number {
	const index = AUDIO_PLAYBACK_RATES.indexOf(current as (typeof AUDIO_PLAYBACK_RATES)[number])
	return AUDIO_PLAYBACK_RATES[(index + 1) % AUDIO_PLAYBACK_RATES.length] ?? 1
}

interface AudioPlayerContextValue {
	audioRef: React.RefObject<HTMLAudioElement | null>
	playing: boolean
	muted: boolean
	currentTime: number
	duration: number
	playbackRate: number
	togglePlay: () => void
	toggleMute: () => void
	seek: (time: number) => void
	seekBy: (delta: number) => void
	cyclePlaybackRate: () => void
}

const AudioPlayerContext = createContext<AudioPlayerContextValue | null>(null)

const useAudioPlayer = () => {
	const ctx = useContext(AudioPlayerContext)
	if (!ctx) throw new Error('AudioPlayer components must be used within <AudioPlayer>')
	return ctx
}

const formatAudioTime = (seconds: number) => {
	if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
	const mins = Math.floor(seconds / 60)
	const secs = Math.floor(seconds % 60)
	return `${mins}:${secs.toString().padStart(2, '0')}`
}

export type AudioPlayerProps = ComponentProps<'div'>

export const AudioPlayer = ({ className, children, onKeyDown, ...props }: AudioPlayerProps) => {
	const audioRef = useRef<HTMLAudioElement | null>(null)
	const [playing, setPlaying] = useState(false)
	const [muted, setMuted] = useState(false)
	const [currentTime, setCurrentTime] = useState(0)
	const [duration, setDuration] = useState(0)
	const [playbackRate, setPlaybackRate] = useState(1)

	useEffect(() => {
		const el = audioRef.current
		if (!el) return
		const onPlay = () => setPlaying(true)
		const onPause = () => setPlaying(false)
		const onEnded = () => setPlaying(false)
		const onTimeUpdate = () => setCurrentTime(el.currentTime)
		const onLoadedMetadata = () => setDuration(el.duration || 0)
		const onVolumeChange = () => setMuted(el.muted)
		const onRateChange = () => setPlaybackRate(el.playbackRate || 1)

		el.addEventListener('play', onPlay)
		el.addEventListener('pause', onPause)
		el.addEventListener('ended', onEnded)
		el.addEventListener('timeupdate', onTimeUpdate)
		el.addEventListener('loadedmetadata', onLoadedMetadata)
		el.addEventListener('volumechange', onVolumeChange)
		el.addEventListener('ratechange', onRateChange)
		return () => {
			el.removeEventListener('play', onPlay)
			el.removeEventListener('pause', onPause)
			el.removeEventListener('ended', onEnded)
			el.removeEventListener('timeupdate', onTimeUpdate)
			el.removeEventListener('loadedmetadata', onLoadedMetadata)
			el.removeEventListener('volumechange', onVolumeChange)
			el.removeEventListener('ratechange', onRateChange)
		}
	}, [])

	const togglePlay = useCallback(() => {
		const el = audioRef.current
		if (!el) return
		if (el.paused) void el.play()
		else el.pause()
	}, [])

	const toggleMute = useCallback(() => {
		const el = audioRef.current
		if (!el) return
		el.muted = !el.muted
	}, [])

	const seek = useCallback((time: number) => {
		const el = audioRef.current
		if (!el) return
		el.currentTime = Math.max(0, Math.min(time, el.duration || time))
	}, [])

	const seekBy = useCallback((delta: number) => {
		const el = audioRef.current
		if (!el) return
		el.currentTime = Math.max(0, Math.min(el.currentTime + delta, el.duration || 0))
	}, [])

	const cyclePlaybackRate = useCallback(() => {
		setPlaybackRate((prev) => {
			const next = nextAudioPlaybackRate(prev)
			if (audioRef.current) audioRef.current.playbackRate = next
			return next
		})
	}, [])

	const handleKeyDown = useCallback(
		(event: KeyboardEvent<HTMLDivElement>) => {
			onKeyDown?.(event)
			if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
			const target = event.target
			if (target instanceof HTMLInputElement) {
				if (event.key.toLowerCase() === 'm') {
					event.preventDefault()
					toggleMute()
				}
				return
			}
			const key = event.key.toLowerCase()
			if (key === 'k') {
				event.preventDefault()
				togglePlay()
			} else if (key === 'm') {
				event.preventDefault()
				toggleMute()
			} else if (event.key === 'ArrowLeft') {
				event.preventDefault()
				seekBy(-5)
			} else if (event.key === 'ArrowRight') {
				event.preventDefault()
				seekBy(5)
			}
		},
		[onKeyDown, togglePlay, toggleMute, seekBy],
	)

	const contextValue = useMemo<AudioPlayerContextValue>(
		() => ({
			audioRef,
			playing,
			muted,
			currentTime,
			duration,
			playbackRate,
			togglePlay,
			toggleMute,
			seek,
			seekBy,
			cyclePlaybackRate,
		}),
		[
			playing,
			muted,
			currentTime,
			duration,
			playbackRate,
			togglePlay,
			toggleMute,
			seek,
			seekBy,
			cyclePlaybackRate,
		],
	)

	return (
		<AudioPlayerContext.Provider value={contextValue}>
			<div className={cn('w-full', className)} onKeyDown={handleKeyDown} {...props}>
				{children}
			</div>
		</AudioPlayerContext.Provider>
	)
}

export type AudioPlayerElementProps = ComponentProps<'audio'> & {
	data?: { base64?: string; mediaType?: string }
}

export const AudioPlayerElement = ({ data, src, className, ...props }: AudioPlayerElementProps) => {
	const { audioRef } = useAudioPlayer()
	const resolvedSrc =
		src ??
		(data?.base64 ? `data:${data.mediaType ?? 'audio/mpeg'};base64,${data.base64}` : undefined)

	return (
		<audio
			ref={audioRef}
			className={cn('hidden', className)}
			preload="metadata"
			src={resolvedSrc}
			{...props}
		>
			<track kind="captions" />
		</audio>
	)
}

export type AudioPlayerControlBarProps = ComponentProps<typeof ButtonGroup>

export const AudioPlayerControlBar = ({
	className,
	children,
	...props
}: AudioPlayerControlBarProps) => (
	<ButtonGroup
		className={cn('w-full items-center rounded-lg border bg-background p-1', className)}
		orientation="horizontal"
		{...props}
	>
		{children}
	</ButtonGroup>
)

export type AudioPlayerPlayButtonProps = ComponentProps<typeof Button>

export const AudioPlayerPlayButton = ({ className, ...props }: AudioPlayerPlayButtonProps) => {
	const { playing, togglePlay } = useAudioPlayer()
	return (
		<Button
			aria-label={playing ? 'Pause' : 'Play'}
			className={cn('size-8 bg-transparent', className)}
			onClick={togglePlay}
			size="icon-sm"
			type="button"
			variant="ghost"
			{...props}
		>
			{playing ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4" />}
		</Button>
	)
}

export type AudioPlayerSeekBackwardButtonProps = ComponentProps<typeof Button> & {
	seekOffset?: number
}

export const AudioPlayerSeekBackwardButton = ({
	seekOffset = 10,
	className,
	...props
}: AudioPlayerSeekBackwardButtonProps) => {
	const { seekBy } = useAudioPlayer()
	return (
		<Button
			aria-label={`Seek backward ${seekOffset} seconds`}
			className={cn('size-8 bg-transparent', className)}
			onClick={() => seekBy(-seekOffset)}
			size="icon-sm"
			type="button"
			variant="ghost"
			{...props}
		>
			<RotateCcwIcon className="size-3.5" />
		</Button>
	)
}

export type AudioPlayerSeekForwardButtonProps = ComponentProps<typeof Button> & {
	seekOffset?: number
}

export const AudioPlayerSeekForwardButton = ({
	seekOffset = 10,
	className,
	...props
}: AudioPlayerSeekForwardButtonProps) => {
	const { seekBy } = useAudioPlayer()
	return (
		<Button
			aria-label={`Seek forward ${seekOffset} seconds`}
			className={cn('size-8 bg-transparent', className)}
			onClick={() => seekBy(seekOffset)}
			size="icon-sm"
			type="button"
			variant="ghost"
			{...props}
		>
			<RotateCwIcon className="size-3.5" />
		</Button>
	)
}

export type AudioPlayerTimeDisplayProps = ComponentProps<'span'>

export const AudioPlayerTimeDisplay = ({ className, ...props }: AudioPlayerTimeDisplayProps) => {
	const { currentTime } = useAudioPlayer()
	return (
		<span
			className={cn('px-1.5 font-mono text-muted-foreground text-xs tabular-nums', className)}
			{...props}
		>
			{formatAudioTime(currentTime)}
		</span>
	)
}

export type AudioPlayerDurationDisplayProps = ComponentProps<'span'>

export const AudioPlayerDurationDisplay = ({
	className,
	...props
}: AudioPlayerDurationDisplayProps) => {
	const { duration } = useAudioPlayer()
	return (
		<span
			className={cn('px-1.5 font-mono text-muted-foreground text-xs tabular-nums', className)}
			{...props}
		>
			{formatAudioTime(duration)}
		</span>
	)
}

export type AudioPlayerTimeRangeProps = ComponentProps<'input'>

export const AudioPlayerTimeRange = ({ className, ...props }: AudioPlayerTimeRangeProps) => {
	const { currentTime, duration, seek } = useAudioPlayer()
	return (
		<input
			aria-label="Audio progress"
			className={cn('mx-1 h-1.5 min-w-16 flex-1 accent-primary', className)}
			max={duration || 0}
			min={0}
			onChange={(e) => seek(Number(e.target.value))}
			step={0.1}
			type="range"
			value={currentTime}
			{...props}
		/>
	)
}

export type AudioPlayerSpeedButtonProps = ComponentProps<typeof Button>

export const AudioPlayerSpeedButton = ({ className, ...props }: AudioPlayerSpeedButtonProps) => {
	const { playbackRate, cyclePlaybackRate } = useAudioPlayer()
	return (
		<Button
			aria-label={`Playback speed ${playbackRate}x`}
			className={cn('h-8 bg-transparent px-1.5 font-mono text-xs tabular-nums', className)}
			onClick={cyclePlaybackRate}
			size="sm"
			type="button"
			variant="ghost"
			{...props}
		>
			{playbackRate}×
		</Button>
	)
}

export type AudioPlayerMuteButtonProps = ComponentProps<typeof Button>

export const AudioPlayerMuteButton = ({ className, ...props }: AudioPlayerMuteButtonProps) => {
	const { muted, toggleMute } = useAudioPlayer()
	return (
		<Button
			aria-label={muted ? 'Unmute' : 'Mute'}
			className={cn('size-8 bg-transparent', className)}
			onClick={toggleMute}
			size="icon-sm"
			type="button"
			variant="ghost"
			{...props}
		>
			{muted ? <VolumeXIcon className="size-4" /> : <Volume2Icon className="size-4" />}
		</Button>
	)
}
