import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'

/** Everything a command touches outside its own arguments, so tests can stand in for the terminal. */
export interface Io {
	env: Record<string, string | undefined>
	/** Whether a person is at the keyboard, so a question can be asked. */
	interactive: boolean
	/** Whether stdout is a terminal, where control characters in a reply could do harm. */
	stdoutIsTerminal: boolean
	/** Results. */
	out: (text: string) => void
	/** Progress, prompts and problems, kept out of a pipe. */
	note: (text: string) => void
	/** All of standard input, or null when it is a terminal. */
	readInput: () => Promise<string | null>
	confirm: (question: string) => Promise<boolean>
	openBrowser: (url: string) => void
	sleep: (ms: number) => Promise<void>
}

const BROWSER_COMMANDS: Partial<Record<NodeJS.Platform, [string, ...string[]]>> = {
	darwin: ['open'],
	// `start` would hand the URL's `&` to cmd.exe.
	win32: ['rundll32', 'url.dll,FileProtocolHandler'],
}

export function terminalIo(): Io {
	const { stdin, stdout, stderr, env, platform } = process
	return {
		env,
		interactive: stdin.isTTY === true && stderr.isTTY === true,
		stdoutIsTerminal: stdout.isTTY === true,
		out: (text) => void stdout.write(`${text}\n`),
		note: (text) => void stderr.write(`${text}\n`),
		readInput: async () => {
			if (stdin.isTTY) return null
			const chunks: Buffer[] = []
			for await (const chunk of stdin) chunks.push(Buffer.from(chunk as Uint8Array))
			return Buffer.concat(chunks).toString('utf8')
		},
		confirm: async (question) => {
			const prompt = createInterface({ input: stdin, output: stderr })
			try {
				return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim())
			} finally {
				prompt.close()
			}
		},
		openBrowser: (url) => {
			const [command, ...args] = BROWSER_COMMANDS[platform] ?? ['xdg-open']
			// The link is printed too, so a machine with no browser is not an error.
			spawn(command, [...args, url], { stdio: 'ignore', detached: true })
				.on('error', () => {})
				.unref()
		},
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	}
}
