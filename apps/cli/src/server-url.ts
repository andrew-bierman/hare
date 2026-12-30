import { usageError } from './errors'

export const HOSTED_SERVER = 'https://hare.biermancollective.com'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const isLoopback = (hostname: string) => LOOPBACK.has(hostname) || hostname.endsWith('.localhost')

/** The origin of a Hare server. Plain HTTP is for this machine only: tokens travel on every request. */
export function serverOrigin(value: string) {
	const url = URL.parse(value.includes('://') ? value : `https://${value}`)
	if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
		throw usageError(`"${value}" is not a server URL.`)
	}
	if (url.protocol === 'http:' && !isLoopback(url.hostname)) {
		throw usageError(`${url.origin} must use https.`)
	}
	return url.origin
}
