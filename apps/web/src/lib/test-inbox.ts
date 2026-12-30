// Mailboxes for automated sign-in tests. Cloudflare Email Routing delivers mail for the addresses in
// `HARE_TEST_INBOX_ADDRESSES` to this Worker, which keeps the latest message to each in `PLATFORM_KV`
// for an hour. A test reads it through the Cloudflare API; no route in the app serves it.
import PostalMime from 'postal-mime'

export type TestInboxEnv = Pick<Cloudflare.Env, 'PLATFORM_KV' | 'HARE_TEST_INBOX_ADDRESSES'>

const MAX_RAW_BYTES = 256 * 1024
const KEEP_SECONDS = 60 * 60
const LINK_PATTERN = /https?:\/\/[^\s<>"')]+/g

export const testInboxKey = (address: string) => `inbox:${address.trim().toLowerCase()}`

export interface TestInboxMessage {
	to: string
	from: string
	subject: string
	text: string
	html: string
	links: string[]
	receivedAt: string
}

function inboxAddresses(env: TestInboxEnv) {
	return (env.HARE_TEST_INBOX_ADDRESSES ?? '')
		.split(',')
		.map((address) => address.trim().toLowerCase())
		.filter(Boolean)
}

export async function receiveTestMail(options: {
	message: ForwardableEmailMessage
	env: TestInboxEnv
}) {
	const { message, env } = options
	const to = message.to.trim().toLowerCase()
	if (!env.PLATFORM_KV || !inboxAddresses(env).includes(to)) {
		message.setReject('Address does not exist')
		return
	}
	if (message.rawSize > MAX_RAW_BYTES) {
		message.setReject('Message too large')
		return
	}
	const parsed = await PostalMime.parse(await new Response(message.raw).arrayBuffer())
	const text = parsed.text ?? ''
	const stored: TestInboxMessage = {
		to,
		from: message.from,
		subject: parsed.subject ?? '',
		text,
		html: parsed.html || '',
		links: [...new Set(text.match(LINK_PATTERN) ?? [])],
		receivedAt: new Date().toISOString(),
	}
	await env.PLATFORM_KV.put(testInboxKey(to), JSON.stringify(stored), {
		expirationTtl: KEEP_SECONDS,
	})
}
