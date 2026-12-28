import { callApi, expect, test } from './fixtures'

// The refused requests are logged by the browser.
test.use({ allowConsoleErrors: true })

test('sign-in that cannot start says so', async ({ page }) => {
	await page.goto('/sign-in')
	await page.route('**/api/auth/sign-in/social', (route) =>
		route.fulfill({ status: 500, json: { message: 'GitHub sign-in is down.' } }),
	)
	await page.getByRole('button', { name: 'Continue with GitHub' }).click()
	await expect(page.getByText('GitHub sign-in is down.')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeEnabled()
})

test('an invite whose sign-in cannot start says so', async ({ page, context, member }) => {
	const invite = await callApi<{ id: string }>({
		request: page.request,
		method: 'POST',
		path: `/api/v1/orgs/${member.orgId}/invites`,
	})
	expect(invite.status).toBe(200)
	await context.clearCookies()
	await page.goto(`/invite/${invite.body.id}`)
	await page.route('**/api/auth/sign-in/social', (route) =>
		route.fulfill({ status: 500, json: { message: 'GitHub sign-in is down.' } }),
	)
	await page.getByRole('button', { name: 'Continue with GitHub' }).click()
	await expect(page.getByText('GitHub sign-in is down.')).toBeVisible()
})
