// Outbound mail through Cloudflare Email Sending: the `EMAIL` binding and `HARE_EMAIL_FROM` in
// wrangler.jsonc. A deployment without both sends no mail, and everything that needs mail says so.
import { takeRateLimitKey } from '@hare/kit'

export type MailEnv = Pick<
	Cloudflare.Env,
	'EMAIL' | 'HARE_EMAIL_FROM' | 'RL_EMAIL_SEND' | 'HARE_RL_ENABLED'
>

export interface OutboundMail {
	to: string
	subject: string
	text: string
	html: string
}

export class MailError extends Error {
	constructor(
		readonly reason: 'not_configured' | 'rate_limited',
		message: string,
	) {
		super(message)
	}
}

export function isMailConfigured(env: MailEnv) {
	return Boolean(env.EMAIL && env.HARE_EMAIL_FROM?.trim())
}

const HTML_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
}

export function escapeHtml(value: string) {
	return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char)
}

/** A plain message with one link, as text and as HTML. */
export function linkMail(options: {
	to: string
	subject: string
	intro: string
	linkLabel: string
	url: string
	outro: string
}): OutboundMail {
	const { to, subject, intro, linkLabel, url, outro } = options
	return {
		to,
		subject,
		text: `${intro}\n\n${linkLabel}: ${url}\n\n${outro}\n`,
		html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(linkLabel)}</a></p><p>${escapeHtml(outro)}</p>`,
	}
}

/** Sends one message. Each recipient has its own rate limit, whoever asks for the mail. */
export async function sendMail(options: { env: MailEnv; mail: OutboundMail }) {
	const { env, mail } = options
	const from = env.HARE_EMAIL_FROM?.trim()
	if (!env.EMAIL || !from) throw new MailError('not_configured', 'Email is not set up.')
	const to = mail.to.trim().toLowerCase()
	if (!(await takeRateLimitKey({ env, bucket: 'email_send', key: to })))
		throw new MailError('rate_limited', 'Too many emails to this address. Try again in a minute.')
	await env.EMAIL.send({
		from: { email: from, name: 'Hare' },
		to,
		subject: mail.subject,
		text: mail.text,
		html: mail.html,
	})
}
