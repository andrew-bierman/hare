import { expect, openSidebar, test } from './fixtures'

test('signed out, the app sends you to sign in, and GitHub is the way in', async ({ page }) => {
	await page.goto('/members')
	await expect(page).toHaveURL(/\/sign-in/)
	await expect(page.getByText('Sign in to Hare')).toBeVisible()
	// Stop at GitHub's door: the test only checks that sign-in heads there.
	await page.route('https://github.com/**', (route) => route.abort())
	const toGithub = page.waitForRequest((r) =>
		r.url().startsWith('https://github.com/login/oauth/authorize'),
	)
	await page.getByRole('button', { name: 'Continue with GitHub' }).click()
	expect(new URL((await toGithub).url()).searchParams.get('client_id')).toBeTruthy()
})

test('a GitHub account off the allowlist is told so', async ({ page }) => {
	// Better Auth lands a refused sign-in (getUserInfo returned null) back here with ?error=.
	await page.goto('/sign-in?error=unable_to_get_user_info')
	await expect(page.getByText('not on the allowlist')).toBeVisible()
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
