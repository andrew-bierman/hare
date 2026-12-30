import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CliError } from './errors'

export interface Callback {
	code: string
	iss?: string
}

export interface CallbackServer {
	redirectUri: string
	/** Settles when the browser comes back from the consent page. */
	result: Promise<Callback>
	close: () => void
}

const page = (title: string, text: string) =>
	`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:20vh auto;max-width:24rem;text-align:center"><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p>`

/** Listens on this machine for the OAuth redirect (RFC 8252 §7.3). */
export async function listenForCallback(options: {
	state: string
	port: number
	timeoutMs: number
}): Promise<CallbackServer> {
	const { state, port, timeoutMs } = options
	const { promise, resolve, reject } = Promise.withResolvers<Callback>()
	// A command that fails before it waits for the browser must not leave an unhandled rejection.
	promise.catch(() => {})

	const server = createServer((req, res) => {
		const reply = (status: number, title: string, text: string) =>
			res
				.writeHead(status, {
					'content-type': 'text/html; charset=utf-8',
					'cache-control': 'no-store',
					'referrer-policy': 'no-referrer',
					connection: 'close',
				})
				.end(page(title, text))
		const { pathname, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1')
		if (req.method !== 'GET' || pathname !== '/callback') return reply(404, 'Not found', '')
		// Another page can reach this port too. Without the state it was not the consent page, so keep waiting.
		if (searchParams.get('state') !== state) {
			return reply(400, 'This link is not for this sign-in', 'Go back to the terminal.')
		}
		const code = searchParams.get('code')
		if (code) {
			reply(200, 'You are signed in to Hare', 'You can close this tab and go back to the terminal.')
			return resolve({ code, iss: searchParams.get('iss') ?? undefined })
		}
		reply(200, 'Hare was not authorized', 'You can close this tab and go back to the terminal.')
		const denied = searchParams.get('error') === 'access_denied'
		reject(new CliError(denied ? 'You denied access.' : 'The server refused the sign-in.'))
	})
	await new Promise<void>((listening, failed) => {
		server.once('error', (error: NodeJS.ErrnoException) =>
			failed(
				error.code === 'EADDRINUSE'
					? new CliError(`Port ${port} is in use.`, { hint: 'Pass another --port.' })
					: error,
			),
		)
		server.listen(port, '127.0.0.1', listening)
	})
	const timer = setTimeout(
		() => reject(new CliError('Nobody finished signing in, so this stopped waiting.')),
		timeoutMs,
	)
	return {
		redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`,
		result: promise,
		close: () => {
			clearTimeout(timer)
			server.close()
			server.closeIdleConnections()
		},
	}
}
