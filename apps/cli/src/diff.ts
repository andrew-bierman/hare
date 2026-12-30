/** One setting that differs. `undefined` means that side does not have it. */
export interface Change {
	path: string
	from: unknown
	to: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

/** The settings that differ between two JSON values. Lists and strings are compared whole. */
export function changes(from: unknown, to: unknown, path = ''): Change[] {
	if (isRecord(from) && isRecord(to)) {
		return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap((key) =>
			changes(
				Object.hasOwn(from, key) ? from[key] : undefined,
				Object.hasOwn(to, key) ? to[key] : undefined,
				path ? `${path}.${key}` : key,
			),
		)
	}
	return same(from, to) ? [] : [{ path, from, to }]
}

/** Equal as JSON, whatever order an object's keys are in. */
function same(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => same(item, b[index]))
	}
	if (isRecord(a) && isRecord(b)) return changes(a, b).length === 0
	return a === b
}

/** A value as lines: text as it reads, anything else as JSON. */
function linesOf(value: unknown): string[] {
	if (value === undefined) return []
	if (typeof value === 'string' && value.includes('\n')) return value.split('\n')
	return JSON.stringify(value, null, 2).split('\n')
}

/** Above this many comparisons, a rewritten text is shown as removed and added whole. */
const MAX_COMPARISONS = 4_000_000

/** The lines only one side has, in order, marked `-` and `+`. */
export function lineDiff(from: readonly string[], to: readonly string[]): string[] {
	let start = 0
	while (start < from.length && start < to.length && from[start] === to[start]) start++
	let end = 0
	while (
		end < from.length - start &&
		end < to.length - start &&
		from[from.length - 1 - end] === to[to.length - 1 - end]
	) {
		end++
	}
	const a = from.slice(start, from.length - end)
	const b = to.slice(start, to.length - end)
	const removed = (line: string) => `- ${line}`
	const added = (line: string) => `+ ${line}`
	if (a.length * b.length > MAX_COMPARISONS) return [...a.map(removed), ...b.map(added)]

	// common[i][j]: the length of the longest common subsequence of a[i..] and b[j..].
	const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			common[i][j] =
				a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
		}
	}
	const lines: string[] = []
	let i = 0
	let j = 0
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			i++
			j++
		} else if (j === b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) {
			lines.push(removed(a[i++]))
		} else {
			lines.push(added(b[j++]))
		}
	}
	return lines
}

/** Changes for a person to read: each setting, then the lines that go and the lines that come. */
export function formatChanges(found: readonly Change[]) {
	return found
		.map(({ path, from, to }) => [path, ...lineDiff(linesOf(from), linesOf(to))].join('\n'))
		.join('\n\n')
}
