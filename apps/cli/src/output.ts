import type { Io } from './io'

/** Control characters other than tab and newline: a reply must not move the cursor or retitle the window. */
const CONTROL = /[^\P{Cc}\t\n]/gu

/** Text someone else wrote, made safe for a terminal. A pipe gets it untouched. */
export function printable(io: Pick<Io, 'stdoutIsTerminal'>, text: string) {
	return io.stdoutIsTerminal ? text.replace(CONTROL, '') : text
}

export function printJson(io: Io, value: unknown) {
	// JSON.stringify escapes C0 controls but not C1, so a terminal still needs the filter.
	io.out(printable(io, JSON.stringify(value, null, 2)))
}

/** Aligned columns. Cells lose their newlines, so a name cannot forge a row. */
export function printTable(
	io: Io,
	header: readonly string[],
	rows: readonly (readonly string[])[],
) {
	const cells = [header, ...rows].map((row) =>
		row.map((cell) => printable(io, cell.replace(/\s+/g, ' '))),
	)
	const widths = header.map((_, column) => Math.max(...cells.map((row) => row[column].length)))
	for (const row of cells) {
		io.out(
			row
				.map((cell, column) => cell.padEnd(widths[column]))
				.join('  ')
				.trimEnd(),
		)
	}
}

/** Micro-USD as dollars, with enough digits that a cheap run does not read as free. */
export function dollars(microUsd: number) {
	const usd = microUsd / 1_000_000
	return `$${usd.toFixed(microUsd !== 0 && Math.abs(usd) < 0.01 ? 6 : 2)}`
}
