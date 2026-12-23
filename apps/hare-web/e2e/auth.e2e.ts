import { expect, openSidebar, test } from './fixtures'

test('signed out, the app sends you to sign in, and GitHub is the way in', async ({ page }) => {
	await page.goto('/members')
	await expect(page).toHaveURL(/\/sign-in/)
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	// Stop at GitHub's door: the test only checks that sign-in heads there.
	await page.route('https://github.com/**', (route) => route.abort())
	const toGithub = page.waitForRequest((r) =>
		r.url().startsWith('https://github.com/login/oauth/authorize'),
	)
	await page.getByRole('button', { name: 'Continue with GitHub' }).click()
	const url = new URL((await toGithub).url())
	expect(url.origin).toBe('https://github.com')
	expect(url.pathname).toBe('/login/oauth/authorize')
	// The exact client from wrangler.jsonc, not just any non-empty value.
	expect(url.searchParams.get('client_id')).toBe('Ov23liI0fQGoxTDwT68B')
	expect(url.searchParams.get('response_type')).toBe('code')
	expect(url.searchParams.get('redirect_uri')).toContain('/api/auth/callback/github')
})

test('Continue with Apple is hidden when Apple sign-in is not configured', async ({ page }) => {
	const res = await page.request.get('/api/v1/sign-in-config')
	expect(res.status()).toBe(200)
	const config = await res.json()
	expect(config).toMatchObject({ githubConfigured: true, appleConfigured: false })
	await page.goto('/sign-in')
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with Apple' })).toHaveCount(0)
})

test('Continue with Apple is shown when configured and starts Apple sign-in', async ({ page }) => {
	await page.route('**/api/v1/sign-in-config', (route) =>
		route.fulfill({
			json: {
				mode: 'hosted',
				githubConfigured: true,
				appleConfigured: true,
				emailPasswordEnabled: false,
			},
		}),
	)
	await page.goto('/')
	// Client-side navigation runs the loader in the browser, where the route intercept applies.
	await page.getByRole('link', { name: 'Sign in', exact: true }).first().click()
	await expect(page).toHaveURL(/\/sign-in/)
	const apple = page.getByRole('button', { name: 'Continue with Apple' })
	await expect(apple).toBeVisible()

	let socialBody: Record<string, unknown> | undefined
	await page.route('**/api/auth/sign-in/social*', async (route) => {
		socialBody = route.request().postDataJSON()
		await route.fulfill({ json: { url: '/sign-in?apple=stub', redirect: true } })
	})
	await apple.click()
	await expect.poll(() => socialBody?.provider).toBe('apple')
	expect(socialBody).toMatchObject({
		provider: 'apple',
		callbackURL: '/',
		errorCallbackURL: '/sign-in',
	})
})

test('a GitHub account off the allowlist is told so', async ({ page }) => {
	// Better Auth lands a refused sign-in (getUserInfo returned null) back here with ?error=.
	await page.goto('/sign-in?error=unable_to_get_user_info')
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	await expect(page.getByText('not on the allowlist')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
})

test.describe('sign out', () => {
	// Signing out ends the session mid-page, so requests that were in flight come back 401.
	test.use({ allowConsoleErrors: true })

	test('ends the session', async ({ page, member, isMobile }) => {
		await page.goto('/')
		await openSidebar(page, isMobile)
		await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
		await page.getByRole('menuitem', { name: 'Sign out' }).click()
		// Signed out, / is the public landing page.
		await expect(page.getByRole('heading', { name: 'Hare', level: 1 })).toBeVisible()
		await page.goto('/members')
		await expect(page).toHaveURL(/\/sign-in/)
	})
})

test('protected API returns 401 without a session and the app redirects to sign-in', async ({
	page,
}) => {
	const res = await page.request.get('/api/v1/catalog/chat')
	expect(res.status()).toBe(401)
	await expect(res.json()).resolves.toMatchObject({
		error: 'UNAUTHORIZED',
		message: 'Send an access token as `Authorization: Bearer`.',
	})
	const session = await page.request.get('/api/auth/get-session')
	expect(session.status()).toBe(200)
	expect((await session.json())?.session ?? null).toBeNull()

	await page.goto('/members')
	await expect(page).toHaveURL(/\/sign-in/)
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	// Loaded, not stuck on a spinner: the sign-in actions are usable.
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
})

test('an invalid session cookie redirects to sign-in instead of a stuck loading state', async ({
	page,
	context,
	member,
}) => {
	await context.addCookies([
		{ name: member.cookie.name, value: 'bogus.invalid.signature', url: member.cookie.url },
	])
	const session = await page.request.get('/api/auth/get-session')
	expect(session.status()).toBe(200)
	expect((await session.json())?.session ?? null).toBeNull()

	await page.goto('/members')
	await expect(page).toHaveURL(/\/sign-in/)
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
})

test('losing the session mid-page redirects to sign-in and the protected API returns 401', async ({
	page,
	context,
	member: _,
}) => {
	await page.goto('/members')
	await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible()

	// Session expiry: the cookie disappears, as it does when the server-side session lapses.
	await context.clearCookies()
	await page.reload()
	await expect(page).toHaveURL(/\/sign-in/)
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()

	const res = await page.request.get('/api/v1/catalog/chat')
	expect(res.status()).toBe(401)
	await expect(res.json()).resolves.toMatchObject({ error: 'UNAUTHORIZED' })
})
