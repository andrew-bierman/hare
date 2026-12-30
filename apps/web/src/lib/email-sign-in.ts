// Sign-in by emailed link (Better Auth's magic link plugin). It never opens sign-up on its own: a link
// goes only to an address that may already sign in, as `canSignInWithEmail` decides.
import { createDb } from '@hare/data'
import { invitation, user } from '@hare/data/auth-schema'
import { isSelfHosted, takeRateLimitKey } from '@hare/kit'
import { APIError } from 'better-auth/api'
import { magicLink } from 'better-auth/plugins'
import { and, eq, gt, sql } from 'drizzle-orm'
import { isMailConfigured, linkMail, type MailEnv, sendMail } from './mailer'

export type EmailSignInEnv = MailEnv &
	Pick<
		Cloudflare.Env,
		'DB' | 'HARE_MODE' | 'HARE_EMAIL_SIGN_IN' | 'HARE_EMAIL_LINK_TTL_SECONDS' | 'PLATFORM_KV'
	>

const SWITCH_KEY = 'switch:email-sign-in'
const DEFAULT_LINK_TTL_SECONDS = 10 * 60
const MIN_LINK_TTL_SECONDS = 60
const MAX_LINK_TTL_SECONDS = 60 * 60

/** How long a sign-in link works: `HARE_EMAIL_LINK_TTL_SECONDS`, kept between a minute and an hour. */
export function emailLinkTtlSeconds(env: Pick<EmailSignInEnv, 'HARE_EMAIL_LINK_TTL_SECONDS'>) {
	const parsed = Number.parseInt(env.HARE_EMAIL_LINK_TTL_SECONDS?.trim() ?? '', 10)
	if (!Number.isFinite(parsed)) return DEFAULT_LINK_TTL_SECONDS
	return Math.min(MAX_LINK_TTL_SECONDS, Math.max(MIN_LINK_TTL_SECONDS, parsed))
}

/** The platform admin's switch, on unless it was turned off. */
export async function readEmailSignInSwitch(env: Pick<EmailSignInEnv, 'PLATFORM_KV'>) {
	return (await env.PLATFORM_KV?.get(SWITCH_KEY)) !== 'off'
}

export async function writeEmailSignInSwitch(options: {
	env: Pick<EmailSignInEnv, 'PLATFORM_KV'>
	on: boolean
}) {
	const { env, on } = options
	if (!env.PLATFORM_KV) throw new Error('PLATFORM_KV is not bound')
	await env.PLATFORM_KV.put(SWITCH_KEY, on ? 'on' : 'off')
}

/**
 * Whether email sign-in works right now, and each thing that decides it: mail is set up
 * (`available`), the deployment has not disabled it (`HARE_EMAIL_SIGN_IN` is not "false"), and the
 * admin switch is on.
 */
export async function emailSignInStatus(env: EmailSignInEnv) {
	const available =
		isMailConfigured(env) && env.HARE_EMAIL_SIGN_IN?.trim().toLowerCase() !== 'false'
	const switchOn = await readEmailSignInSwitch(env)
	return {
		available,
		switchOn,
		canSwitch: Boolean(env.PLATFORM_KV),
		enabled: available && switchOn,
		linkMinutes: Math.round(emailLinkTtlSeconds(env) / 60),
	}
}

/**
 * Whether an address may be sent a sign-in link: it already has an account, or sign-up is open
 * (self-host, launched), or it has a pending invitation that has not expired.
 */
export async function canSignInWithEmail(options: {
	env: Pick<EmailSignInEnv, 'DB' | 'HARE_MODE'>
	launched: boolean
	email: string
}) {
	const { env, launched } = options
	const email = options.email.trim().toLowerCase()
	if (!email) return false
	const db = createDb(env.DB)
	const [existing] = await db
		.select({ id: user.id })
		.from(user)
		.where(eq(sql`lower(${user.email})`, email))
		.limit(1)
	if (existing) return true
	if (isSelfHosted(env.HARE_MODE) || launched) return true
	const [invite] = await db
		.select({ id: invitation.id })
		.from(invitation)
		.where(
			and(
				eq(sql`lower(${invitation.email})`, email),
				eq(invitation.status, 'pending'),
				gt(invitation.expiresAt, new Date()),
			),
		)
		.limit(1)
	return Boolean(invite)
}

/**
 * Keeps work alive past the response. The Worker passes its own `waitUntil`: this module is also loaded
 * by the E2E seed under Node, which cannot import `cloudflare:workers`.
 */
export type WaitUntil = (work: Promise<unknown>) => void

/** The Better Auth plugin: `POST /sign-in/magic-link` and `GET /magic-link/verify`. */
export function emailSignIn(options: {
	env: EmailSignInEnv
	launched: boolean
	waitUntil?: WaitUntil
}) {
	const { env, launched, waitUntil } = options
	const expiresIn = emailLinkTtlSeconds(env)
	const minutes = Math.round(expiresIn / 60)
	return magicLink({
		expiresIn,
		// The database holds only a hash, so reading it does not give anyone a working link.
		storeToken: 'hashed',
		sendMagicLink: async ({ email, url }) => {
			if (!(await emailSignInStatus(env)).enabled)
				throw new APIError('FORBIDDEN', { message: 'Email sign-in is turned off.' })
			const to = email.trim().toLowerCase()
			// Counted for every address, so the answer says nothing about who has an account.
			if (!(await takeRateLimitKey({ env, bucket: 'email_send', key: `ask:${to}` })))
				throw new APIError('TOO_MANY_REQUESTS', {
					message: 'Too many tries for this address. Wait a minute and try again.',
				})
			// Checked and sent after the response, which is the same whether or not a link goes out.
			const delivery = (async () => {
				if (!(await canSignInWithEmail({ env, launched, email: to }))) return
				await sendMail({
					env,
					mail: linkMail({
						to,
						subject: 'Your Hare sign-in link',
						intro: 'Use this link to sign in to Hare.',
						linkLabel: 'Sign in to Hare',
						url,
						outro: `It works once and stops working after ${minutes} minutes. If you did not ask for it, you can ignore this email.`,
					}),
				})
			})().catch((error) => console.error('Could not send a sign-in link', error))
			// Without one there is no response to outlive; the work is already running.
			waitUntil?.(delivery)
		},
	})
}
