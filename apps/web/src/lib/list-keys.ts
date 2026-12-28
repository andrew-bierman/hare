import { useState } from 'react'

/** Maintains deterministic, stable React keys for editable index-addressed form arrays. */
export function useListKeys(initialLength: number) {
	const [state, setState] = useState(() => ({
		nextId: initialLength,
		keys: Array.from({ length: initialLength }, (_, n) => `row-${n}`),
	}))
	return {
		keyAt: (index: number) => state.keys[index] ?? `row-extra-${state.nextId + index}`,
		append: (count = 1) =>
			setState((prev) => ({
				nextId: prev.nextId + count,
				keys: [...prev.keys, ...Array.from({ length: count }, (_, n) => `row-${prev.nextId + n}`)],
			})),
		removeAt: (index: number) =>
			setState((prev) => ({
				...prev,
				keys: prev.keys.filter((_, i) => i !== index),
			})),
		replaceRange: (index: number, insertedCount: number) =>
			setState((prev) => {
				const inserted = Array.from({ length: insertedCount }, (_, n) => `row-${prev.nextId + n}`)
				return {
					nextId: prev.nextId + insertedCount,
					keys: [...prev.keys.slice(0, index), ...inserted, ...prev.keys.slice(index + 1)],
				}
			}),
	}
}
