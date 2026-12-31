import { useLayoutEffect, useRef, useState } from 'react'

/** Tracks whether an element's width is at least `minWidth` px via ResizeObserver. */
export function useContainerWide(minWidth: number) {
	const ref = useRef<HTMLDivElement>(null)
	const [isWide, setIsWide] = useState(true)

	useLayoutEffect(() => {
		const el = ref.current
		if (!el) return
		const update = (width: number) => {
			setIsWide((prev) => {
				const next = width >= minWidth
				return prev === next ? prev : next
			})
		}
		update(el.getBoundingClientRect().width)
		if (typeof ResizeObserver === 'undefined') return
		const observer = new ResizeObserver((entries) => {
			const entry = entries[0]
			if (entry) update(entry.contentRect.width)
		})
		observer.observe(el)
		return () => observer.disconnect()
	}, [minWidth])

	return { ref, isWide }
}
