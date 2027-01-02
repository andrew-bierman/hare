// `@cloudflare/codemode` (0.5.10, and still 0.5.12) logs every failed call from sandboxed code with the whole
// error and the name the code called. Both can repeat what a person typed or fetched, and the package takes no
// logger. Remove this once the package stops logging them or lets us supply one (#1340).

/** Wraps `target.error` so that codemode's line keeps only the error's name. Every other call is unchanged. */
export function quietCodemodeLog(target: Pick<Console, 'error'>) {
	const log = target.error.bind(target)
	target.error = function withoutCodemodeDetail(...args: unknown[]) {
		const [first, error] = args
		if (typeof first !== 'string' || !first.startsWith('codemode: ')) return log(...args)
		const name = error instanceof Error && /^\w{1,40}$/.test(error.name) ? error.name : 'Error'
		log(`codemode: a call from sandboxed code failed (${name})`)
	}
}
