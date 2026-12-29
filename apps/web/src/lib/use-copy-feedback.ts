// Shared clipboard copy hook with automatic timer replacement and unmount cleanup.
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useCopyToClipboard } from 'usehooks-ts'

export function useCopyFeedback<T = true>(durationMs = 1500) {
	const [, copyToClipboard] = useCopyToClipboard()
	const [copied, setCopied] = useState<T | null>(null)
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) clearTimeout(timerRef.current)
		}
	}, [])

	const copy = useCallback(
		async (
			text: string,
			options?: {
				key?: T
				errorMessage?: string
			},
		): Promise<boolean> => {
			const ok = await copyToClipboard(text)
			if (!ok) {
				if (options?.errorMessage) toast.error(options.errorMessage)
				return false
			}
			const key = (options?.key ?? true) as T
			setCopied(key)
			if (timerRef.current !== null) clearTimeout(timerRef.current)
			timerRef.current = setTimeout(() => {
				timerRef.current = null
				setCopied((cur) => (cur === key ? null : cur))
			}, durationMs)
			return true
		},
		[copyToClipboard, durationMs],
	)

	return { copied, copy }
}
