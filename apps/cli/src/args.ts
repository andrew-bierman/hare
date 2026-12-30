import { parseArgs, type ParseArgsConfig } from 'node:util'
import { usageError } from './errors'

type OptionsConfig = NonNullable<ParseArgsConfig['options']>
export type FlagValues = Record<string, string | boolean | Array<string | boolean> | undefined>

/** Flags every command takes. */
export const COMMON_FLAGS = {
	server: { type: 'string' },
	json: { type: 'boolean' },
	help: { type: 'boolean', short: 'h' },
} as const satisfies OptionsConfig

/** Parses one command's arguments, turning a mistake into a usage error instead of a stack trace. */
export function parseFlags<T extends OptionsConfig>(argv: readonly string[], options: T) {
	try {
		return parseArgs({
			args: [...argv],
			options: { ...COMMON_FLAGS, ...options },
			allowPositionals: true,
			allowNegative: true,
			strict: true,
		})
	} catch (error) {
		throw usageError(error instanceof Error ? error.message.split('. ')[0] : String(error))
	}
}

/** A whole number of at least `min` from a flag. */
export function integerFlag(options: { flag: string; value: string; min: number; max: number }) {
	const { flag, value, min, max } = options
	const number = /^\d+$/.test(value) ? Number(value) : Number.NaN
	if (!(number >= min && number <= max)) {
		throw usageError(`--${flag} takes a whole number from ${min} to ${max}.`)
	}
	return number
}
