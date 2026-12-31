import type { Page } from '@playwright/test'
import { createDb } from '@hare/data'
import { account } from '@hare/data/auth-schema'
import { getPlatformProxy } from 'wrangler'
import { expect, openSidebar, test } from './fixtures'
import type { Member } from './seed'

const E2E_STATE = '.wrangler/e2e'

let platform: Awaited<ReturnType<typeof getPlatformProxy<Cloudflare.Env>>> | undefined

async function env() {
	platform ??= await getPlatformProxy<Cloudflare.Env>({
		configPath: 'wrangler.jsonc',
		persist: { path: `${E2E_STATE}/v3` },
		remoteBindings: false,
	})
	return platform.env
}

test.afterAll(async () => {
	await platform?.dispose()
	platform = undefined
})

/**
 * Inserts a linked account row for the seeded member, the same shape Better Auth's OAuth callback
 * writes. The dev server owns the SQLite file, so retry briefly if a concurrent write is busy.
 */
async function seedLinkedAccount(member: Member, providerId: string) {
	const db = createDb((await env()).DB)
	const id = `e2e-${crypto.randomUUID()}`
	for (let attempt = 0; ; attempt++) {
		try {
			await db.insert(account).values({
				id,
				accountId: `${providerId}-${id}`,
				providerId,
				userId: member.user.id,
			})
			return id
		} catch (error) {
			if (attempt >= 12) throw error
			await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)))
		}
	}
}

async function openAccountFromUserMenu(page: Page, member: Member, isMobile: boolean) {
	await page.goto('/')
	await openSidebar(page, isMobile)
	await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
	await page.getByRole('menuitem', { name: 'Account settings' }).click()
	await expect(page).toHaveURL(/\/account$/)
}

test('the user menu opens account settings, which lists linked sign-in methods', async ({
	page,
	member,
	isMobile,
}) => {
	await seedLinkedAccount(member, 'github')
	await seedLinkedAccount(member, 'credential')
	await openAccountFromUserMenu(page, member, isMobile)
	await expect(page.getByRole('heading', { name: 'Account settings' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Account settings' })).toHaveText(
		'Account settings',
	)
	await expect(page.getByRole('heading', { name: 'Linked accounts' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Linked accounts' })).toHaveText('Linked accounts')
	await expect(page.getByText('GitHub', { exact: true })).toBeVisible()
	await expect(page.getByText('Email and password', { exact: true })).toBeVisible()
	// GitHub is already linked; Apple is not configured in the E2E environment.
	await expect(page.getByRole('button', { name: 'Link GitHub', exact: true })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Link Apple', exact: true })).toHaveCount(0)
})

test('unlinks one account, then refuses to remove the last sign-in method', async ({
	page,
	member,
}) => {
	const githubId = await seedLinkedAccount(member, 'github')
	await seedLinkedAccount(member, 'credential')
	await page.goto('/account')

	await expect(page.getByRole('button', { name: /^Unlink / })).toHaveCount(2)
	await expect(page.getByText(/cannot remove your last sign-in method/i)).toHaveCount(0)

	await page.getByRole('button', { name: 'Unlink Email and password' }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Unlink' }).click()
	await expect(page.getByText('Email and password', { exact: true })).toHaveCount(0)
	await expect(page.getByText('GitHub', { exact: true })).toBeVisible()

	const unlinkGithub = page.getByRole('button', { name: 'Unlink GitHub', exact: true })
	await expect(unlinkGithub).toBeDisabled()
	await expect(page.getByText(/cannot remove your last sign-in method/i)).toBeVisible()

	// The server enforces the same last-method refusal, not just the disabled button.
	const direct = await page.request.post('/api/auth/unlink-account', {
		data: { accountId: githubId },
		headers: { origin: new URL(page.url()).origin },
	})
	expect(direct.status()).toBe(400)
	expect((await direct.json()) as { message?: string }).toMatchObject({
		message: expect.stringMatching(/last account/i),
	})
	await expect(page.getByText('GitHub', { exact: true })).toBeVisible()
})

test('links GitHub through linkSocial and returns to the account page', async ({
	page,
	member,
}) => {
	await seedLinkedAccount(member, 'credential')
	await page.goto('/account')
	await expect(page.getByRole('heading', { name: 'Linked accounts' })).toBeVisible()

	const linkButton = page.getByRole('button', { name: 'Link GitHub', exact: true })
	await expect(linkButton).toBeVisible()
	// Stop at GitHub's door, like the sign-in e2e does.
	await page.route('https://github.com/**', (route) => route.abort())
	const toGithub = page.waitForRequest((r) =>
		r.url().startsWith('https://github.com/login/oauth/authorize'),
	)
	const linkRequest = page.waitForRequest(
		(r) => r.method() === 'POST' && r.url().endsWith('/api/auth/link-social'),
	)
	await linkButton.click()

	const request = await linkRequest
	expect(request.postDataJSON()).toMatchObject({
		provider: 'github',
		callbackURL: '/account',
		errorCallbackURL: '/account',
	})
	const response = await request.response()
	expect(response?.status()).toBe(200)
	// The client followed the link-social redirect to GitHub's authorize URL, with the exact client.
	const githubUrl = new URL((await toGithub).url())
	expect(githubUrl.origin).toBe('https://github.com')
	expect(githubUrl.pathname).toBe('/login/oauth/authorize')
	expect(githubUrl.searchParams.get('client_id')).toBe('Ov23liI0fQGoxTDwT68B')
	expect(githubUrl.searchParams.get('response_type')).toBe('code')
	expect(githubUrl.searchParams.get('redirect_uri')).toContain('/api/auth/callback/github')
})

test('offers Apple linking only when the server reports appleConfigured', async ({
	page,
	member,
	isMobile,
}) => {
	await seedLinkedAccount(member, 'credential')
	await page.goto('/')
	// The account loader fetches the public sign-in config on client-side navigation.
	await page.route('**/api/v1/sign-in-config', (route) =>
		route.fulfill({
			json: {
				mode: 'hosted',
				githubConfigured: true,
				emailPasswordEnabled: false,
				appleConfigured: true,
			},
		}),
	)
	await openSidebar(page, isMobile)
	await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
	await page.getByRole('menuitem', { name: 'Account settings' }).click()
	await expect(page).toHaveURL(/\/account$/)
	await expect(page.getByRole('button', { name: 'Link GitHub', exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Link Apple', exact: true })).toBeVisible()
})
