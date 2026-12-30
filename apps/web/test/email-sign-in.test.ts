import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	acceptInviteOp,
	getSignInConfigOp,
	inviteByEmailOp,
	invoke,
	listMembersAndInvitesOp,
	OperationError,
	type Principal,
	setEmailSignInOp,
} from '@hare/core'
import { createDb } from '@hare/data'
import { invitation as invitationTable, user as userTable } from '@hare/data/auth-schema'
import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuth } from '../src/lib/auth'
import { requireMember } from '../src/lib/auth-guards'
import {
	canSignInWithEmail,
	emailLinkTtlSeconds,
	emailSignInStatus,
	writeEmailSignInSwitch,
} from '../src/lib/email-sign-in'
import { linkMail, sendMail } from '../src/lib/mailer'
import { receiveTestMail, testInboxKey } from '../src/lib/test-inbox'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const FROM = 'noreply@mail.hare.test'

type Sent = Parameters<NonNullable<Cloudflare.Env['EMAIL']>['send']>[0]

function mailEnv(overrides: Partial<Cloudflare.Env> = {}) {
	const sent: Sent[] = []
	const mailer: Cloudflare.Env = {
		...env,
		EMAIL: {
			send: async (message) => {
				sent.push(message)
			},
		},
		HARE_EMAIL_FROM: FROM,
		...overrides,
	}
	return { sent, env: mailer }
}

const asPrincipal = (user: { id: string; name: string; email: string }): Principal => ({
	user: { id: user.id, name: user.name, email: user.email, image: null },
	isPlatformAdmin: async () => true,
})

function askForLink(options: { auth: ReturnType<typeof createAuth>; email: string }) {
	return options.auth.handler(
		new Request(`${BASE}/api/auth/sign-in/magic-link`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({
				email: options.email,
				callbackURL: '/',
				errorCallbackURL: '/sign-in',
			}),
		}),
	)
}

const linkIn = (message: Sent | undefined) =>
	/https:\/\/hare\.test\/api\/auth\/magic-link\/verify\S+/.exec(message?.text ?? '')?.[0] ?? ''

async function emailInvite(email: string) {
	const owner = await signUp(`owner-of-${email}`)
	const { organizationId } = await requireMember({ auth, headers: owner.headers })
	const sent: Parameters<NonNullable<Parameters<typeof invoke>[1]['sendLinkMail']>>[0][] = []
	const invite = await invoke(
		inviteByEmailOp,
		{
			db,
			webhookBaseUrl: BASE,
			sendLinkMail: async (mail) => {
				sent.push(mail)
			},
		},
		asPrincipal(owner.user),
		{ email },
		organizationId,
	)
	return { owner, organizationId, invite, sent }
}

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))
beforeEach(() => writeEmailSignInSwitch({ env, on: true }))

describe('who may be sent a sign-in link', () => {
	it('refuses an unknown address while sign-up is closed', async () => {
		expect(await canSignInWithEmail({ env, launched: false, email: 'nobody@example.com' })).toBe(
			false,
		)
	})

	it('admits an address with an account, whatever its case', async () => {
		await signUp('has-account@example.com')
		expect(
			await canSignInWithEmail({ env, launched: false, email: ' Has-Account@Example.com ' }),
		).toBe(true)
	})

	it('admits an address with a pending invitation, and not once it has expired or been revoked', async () => {
		const { invite } = await emailInvite('invited@example.com')
		const allowed = () => canSignInWithEmail({ env, launched: false, email: 'invited@example.com' })
		expect(await allowed()).toBe(true)
		await db
			.update(invitationTable)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(invitationTable.id, invite.id))
		expect(await allowed()).toBe(false)
		await db
			.update(invitationTable)
			.set({ expiresAt: new Date(Date.now() + 60_000), status: 'canceled' })
			.where(eq(invitationTable.id, invite.id))
		expect(await allowed()).toBe(false)
	})

	it('admits anyone once launched or when self-hosted', async () => {
		expect(await canSignInWithEmail({ env, launched: true, email: 'new@example.com' })).toBe(true)
		expect(
			await canSignInWithEmail({
				env: { ...env, HARE_MODE: 'self' },
				launched: false,
				email: 'new@example.com',
			}),
		).toBe(true)
	})
})

describe('sign-in link', () => {
	it('signs an invited address in once, and the invite can then be accepted', async () => {
		const { invite, organizationId } = await emailInvite('e2e-invitee@example.com')
		const mail = mailEnv()
		const mailAuth = createAuth(mail.env)

		const asked = await askForLink({ auth: mailAuth, email: 'E2E-Invitee@example.com' })
		expect(asked.status).toBe(200)
		await vi.waitFor(() => expect(mail.sent).toHaveLength(1))
		const [message] = mail.sent
		expect(message?.to).toBe('e2e-invitee@example.com')
		expect(message?.from).toEqual({ email: FROM, name: 'Hare' })
		expect(message?.text).toContain('works once')
		const link = linkIn(message)
		expect(link).toContain('/api/auth/magic-link/verify?token=')

		const first = await mailAuth.handler(new Request(link, { redirect: 'manual' }))
		expect(first.status).toBe(302)
		expect(first.headers.get('location')).toBe(`${BASE}/`)
		expect(first.headers.get('set-cookie')).toContain('session_token')
		const [created] = await db
			.select()
			.from(userTable)
			.where(eq(userTable.email, 'e2e-invitee@example.com'))
		expect(created?.emailVerified).toBe(true)

		const again = await mailAuth.handler(new Request(link, { redirect: 'manual' }))
		expect(again.headers.get('location')).toContain('/sign-in?error=')
		expect(again.headers.get('set-cookie') ?? '').not.toContain('session_token')

		if (!created) throw new Error('expected the invitee to exist')
		const joined = await invoke(acceptInviteOp, { db }, asPrincipal(created), {
			invitationId: invite.id,
		})
		expect(joined).toEqual({ organizationId, role: 'member' })
	})

	it('answers the same for an address that may not sign in, and sends nothing', async () => {
		const mail = mailEnv()
		const asked = await askForLink({ auth: createAuth(mail.env), email: 'stranger@example.com' })
		expect(asked.status).toBe(200)
		expect(await asked.json()).toEqual({ status: true })
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(mail.sent).toHaveLength(0)
		expect(
			await db.select().from(userTable).where(eq(userTable.email, 'stranger@example.com')),
		).toHaveLength(0)
	})

	it('refuses a made-up token', async () => {
		const res = await createAuth(mailEnv().env).handler(
			new Request(`${BASE}/api/auth/magic-link/verify?token=guess&errorCallbackURL=/sign-in`, {
				redirect: 'manual',
			}),
		)
		expect(res.headers.get('location')).toContain('error=INVALID_TOKEN')
	})

	it('sends nothing when the admin switch is off, the deployment disables it, or mail is not set up', async () => {
		await signUp('switch@example.com')
		const off = mailEnv()
		await writeEmailSignInSwitch({ env, on: false })
		expect(
			(await askForLink({ auth: createAuth(off.env), email: 'switch@example.com' })).status,
		).toBe(403)
		await writeEmailSignInSwitch({ env, on: true })

		const disabled = mailEnv({ HARE_EMAIL_SIGN_IN: 'false' })
		expect(
			(await askForLink({ auth: createAuth(disabled.env), email: 'switch@example.com' })).status,
		).toBe(403)

		expect((await askForLink({ auth, email: 'switch@example.com' })).status).toBe(403)
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect([...off.sent, ...disabled.sent]).toHaveLength(0)
	})

	it('limits how often one address can be asked for', async () => {
		await signUp('limited@example.com')
		const keys: string[] = []
		const mail = mailEnv({
			RL_EMAIL_SEND: {
				limit: async ({ key }: { key: string }) => {
					keys.push(key)
					return { success: keys.length <= 1 }
				},
			},
		})
		const limitedAuth = createAuth(mail.env)
		expect((await askForLink({ auth: limitedAuth, email: 'limited@example.com' })).status).toBe(200)
		expect((await askForLink({ auth: limitedAuth, email: 'limited@example.com' })).status).toBe(429)
		expect(keys[0]).toBe('email_send:ask:limited@example.com')
	})

	it('keeps the link lifetime between a minute and an hour', () => {
		expect(emailLinkTtlSeconds({})).toBe(600)
		expect(emailLinkTtlSeconds({ HARE_EMAIL_LINK_TTL_SECONDS: '120' })).toBe(120)
		expect(emailLinkTtlSeconds({ HARE_EMAIL_LINK_TTL_SECONDS: '5' })).toBe(60)
		expect(emailLinkTtlSeconds({ HARE_EMAIL_LINK_TTL_SECONDS: '999999' })).toBe(3600)
		expect(emailLinkTtlSeconds({ HARE_EMAIL_LINK_TTL_SECONDS: 'soon' })).toBe(600)
	})
})

describe('settings', () => {
	it('reports what is in effect and lets a platform admin switch it', async () => {
		const mail = mailEnv()
		const deps = {
			db,
			emailSignIn: {
				status: () => emailSignInStatus(mail.env),
				setSwitch: (on: boolean) => writeEmailSignInSwitch({ env: mail.env, on }),
			},
		}
		expect(await emailSignInStatus(env)).toMatchObject({ available: false, enabled: false })
		expect(await invoke(getSignInConfigOp, deps, null, undefined)).toMatchObject({
			emailLinkEnabled: true,
			emailLinkMinutes: 10,
		})
		const admin = await signUp('switch-admin@example.com')
		const off = await invoke(setEmailSignInOp, deps, asPrincipal(admin.user), { enabled: false })
		expect(off).toMatchObject({ switchOn: false, enabled: false, available: true })
		expect(await invoke(getSignInConfigOp, deps, null, undefined)).toMatchObject({
			emailLinkEnabled: false,
		})
		await expect(
			invoke(
				setEmailSignInOp,
				deps,
				{ ...asPrincipal(admin.user), isPlatformAdmin: async () => false },
				{ enabled: true },
			),
		).rejects.toBeInstanceOf(OperationError)
	})
})

describe('invite by email', () => {
	it('emails the invite link, shows who it is for, and sends the same invite again', async () => {
		const { owner, organizationId, invite, sent } = await emailInvite('Teammate@Example.com')
		expect(invite.email).toBe('teammate@example.com')
		expect(sent).toHaveLength(1)
		expect(sent[0]?.to).toBe('teammate@example.com')
		expect(sent[0]?.url).toBe(`${BASE}/invite/${invite.id}`)

		const listing = await invoke(
			listMembersAndInvitesOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		expect(listing.invitations).toEqual([
			expect.objectContaining({ id: invite.id, email: 'teammate@example.com' }),
		])

		const resent: string[] = []
		const again = await invoke(
			inviteByEmailOp,
			{
				db,
				webhookBaseUrl: BASE,
				sendLinkMail: async (mail) => {
					resent.push(mail.url)
				},
			},
			asPrincipal(owner.user),
			{ email: 'teammate@example.com' },
			organizationId,
		)
		expect(again.id).toBe(invite.id)
		expect(resent).toEqual([`${BASE}/invite/${invite.id}`])
	})

	it('refuses an existing member, and a server that cannot send mail', async () => {
		const owner = await signUp('solo-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const deps = { db, webhookBaseUrl: BASE, sendLinkMail: async () => {} }
		await expect(
			invoke(
				inviteByEmailOp,
				deps,
				asPrincipal(owner.user),
				{ email: 'solo-owner@example.com' },
				organizationId,
			),
		).rejects.toMatchObject({ status: 'CONFLICT' })
		await expect(
			invoke(
				inviteByEmailOp,
				{ db, webhookBaseUrl: BASE },
				asPrincipal(owner.user),
				{ email: 'someone@example.com' },
				organizationId,
			),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })
	})
})

describe('mailer', () => {
	it('escapes what it puts in HTML and limits mail per recipient', async () => {
		const mail = linkMail({
			to: 'a@example.com',
			subject: 'Hi',
			intro: '<b>Org</b> & co',
			linkLabel: 'Open',
			url: 'https://hare.test/invite/1?a=1&b=2',
			outro: 'Bye',
		})
		expect(mail.html).toContain('&lt;b&gt;Org&lt;/b&gt; &amp; co')
		expect(mail.html).toContain('href="https://hare.test/invite/1?a=1&amp;b=2"')
		expect(mail.text).toContain('Open: https://hare.test/invite/1?a=1&b=2')

		const limited = mailEnv({
			RL_EMAIL_SEND: { limit: async () => ({ success: false }) },
		})
		await expect(sendMail({ env: limited.env, mail })).rejects.toMatchObject({
			reason: 'rate_limited',
		})
		await expect(sendMail({ env, mail })).rejects.toMatchObject({ reason: 'not_configured' })
		expect(limited.sent).toHaveLength(0)
	})
})

describe('test mailbox', () => {
	const inbound = (options: { to: string; body: string }) => {
		const raw = `From: Hare <${FROM}>\r\nTo: ${options.to}\r\nSubject: Your Hare sign-in link\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${options.body}\r\n`
		const bytes = new TextEncoder().encode(raw)
		const rejected: string[] = []
		const message = {
			from: FROM,
			to: options.to,
			raw: new Response(bytes).body,
			rawSize: bytes.byteLength,
			headers: new Headers(),
			setReject: (reason: string) => {
				rejected.push(reason)
			},
		} as unknown as ForwardableEmailMessage
		return { message, rejected }
	}
	const inboxEnv = { ...env, HARE_TEST_INBOX_ADDRESSES: 'e2e@mail.hare.test' }

	it('keeps the latest message to a test address, with its links', async () => {
		const { message, rejected } = inbound({
			to: 'E2E@mail.hare.test',
			body: 'Sign in to Hare: https://hare.test/api/auth/magic-link/verify?token=abc&callbackURL=%2F',
		})
		await receiveTestMail({ message, env: inboxEnv })
		expect(rejected).toEqual([])
		const stored = await env.PLATFORM_KV?.get(testInboxKey('e2e@mail.hare.test'), 'json')
		expect(stored).toMatchObject({
			to: 'e2e@mail.hare.test',
			subject: 'Your Hare sign-in link',
			links: ['https://hare.test/api/auth/magic-link/verify?token=abc&callbackURL=%2F'],
		})
	})

	it('rejects mail to any other address', async () => {
		const { message, rejected } = inbound({ to: 'someone@mail.hare.test', body: 'hello' })
		await receiveTestMail({ message, env: inboxEnv })
		expect(rejected).toEqual(['Address does not exist'])
		expect(await env.PLATFORM_KV?.get(testInboxKey('someone@mail.hare.test'))).toBeNull()
	})
})
