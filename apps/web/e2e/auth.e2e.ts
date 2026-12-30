import {
	expect,
	getMe,
	isSignInPage,
	openSidebar,
	revokeSession,
	SIGN_IN_FIRST,
	test,
} from './fixtures'

test('signed out, the app sends you to sign in, and GitHub is the way in', async ({ page }) => {
	await page.goto('/members')
	await expect(page).toHaveURL(isSignInPage)
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	// Stop at GitHub's door: the test only checks that sign-in heads there.
	await page.route('https://github.com/**', (route) => route.abort())
	const toGithub = page.waitForRequest((r) =>
		r.url().startsWith('https://github.com/login/oauth/authorize'),
	)
	await page.getByRole('button', { name: 'Continue with GitHub' }).click()
	const authorize = new URL((await toGithub).url())
	expect(authorize.origin + authorize.pathname).toBe('https://github.com/login/oauth/authorize')
	const params = authorize.searchParams
	expect(params.get('response_type')).toBe('code')
	expect(params.get('redirect_uri')).toBe('http://localhost:5173/api/auth/callback/github')
	// Not pinned: a local .dev.vars may point GITHUB_CLIENT_ID at another OAuth app than wrangler.jsonc.
	expect(params.get('client_id')).toMatch(/\S/)
	// Better Auth's GitHub defaults; the allowlist check needs the profile and nothing wider.
	expect(params.get('scope')?.split(' ').sort()).toEqual(['read:user', 'user:email'])
	// A SHA-256 challenge is 43 characters of unpadded base64url.
	expect(params.get('code_challenge_method')).toBe('S256')
	expect(params.get('code_challenge')).toMatch(/^[\w-]{43}$/)
	expect(params.get('state')).toMatch(/^[\w-]{32,}$/)
})

test('signed out, the API answers 401 and every signed-in page leads to sign in', async ({
	page,
}) => {
	const me = await page.request.get('/api/v1/me')
	expect(me.status()).toBe(401)
	expect(await me.json()).toEqual(SIGN_IN_FIRST)
	for (const path of ['/members', '/agents', '/chat/agent_signed-out']) {
		await page.goto(path)
		await expect(page, path).toHaveURL(isSignInPage)
		await expect(page.getByText('Sign in to Hare')).toBeVisible()
	}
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
	await expect(page).toHaveURL(isSignInPage)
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
	await expect(
		page.getByText(
			"We couldn't sign you in. Hare is invite-only for now: open your invite link to join, or try again.",
			{
				exact: true,
			},
		),
	).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
})

test('a session ended elsewhere sends the next page load to sign in', async ({
	page,
	member,
	request,
}) => {
	await page.goto('/members')
	await expect(page).toHaveURL((url) => url.pathname === '/members')
	await revokeSession({ request, member })
	// The browser still sends its cookie, so it is the server that turns the session down.
	const cookies = await page.context().cookies()
	expect(cookies.map((c) => c.name)).toContain(member.cookie.name)
	const me = await page.request.get('/api/v1/me')
	expect(me.status()).toBe(401)
	expect(await me.json()).toEqual(SIGN_IN_FIRST)
	await page.goto('/members')
	await expect(page).toHaveURL(isSignInPage)
})

test.describe('sign out', () => {
	// Signing out ends the session mid-page, so requests that were in flight come back 401.
	test.use({ allowConsoleErrors: true })

	test('ends the session', async ({ page, member, isMobile, request }) => {
		// Works before, so the 401 after can only come from signing out.
		expect((await getMe({ request, member })).status()).toBe(200)
		await page.goto('/')
		await openSidebar(page, isMobile)
		await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
		await page.getByRole('menuitem', { name: 'Sign out' }).click()
		// Signed out, / is the public landing page.
		await expect(page.getByRole('heading', { name: 'Hare', level: 1 })).toBeVisible()
		await page.goto('/members')
		await expect(page).toHaveURL(isSignInPage)
		// The server ended the session too: a copy of the cookie is worthless.
		const replayed = await getMe({ request, member })
		expect(replayed.status()).toBe(401)
		expect(await replayed.json()).toEqual(SIGN_IN_FIRST)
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
