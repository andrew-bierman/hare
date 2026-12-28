import { expect, scrollUntilVisible, test } from './fixtures'

// The suite runs with HARE_LAUNCHED=false; CI runs this file again with HARE_LAUNCHED=true.
const launched = process.env.HARE_LAUNCHED === 'true'

test('signed out, / is the landing page and leads to sign-in', async ({ page }) => {
	await page.goto('/')
	await expect(page.getByRole('heading', { name: 'Hare', level: 1 })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Hare', level: 1 })).toHaveText('Hare')
	const cta = launched ? 'Get started with GitHub' : 'Sign in'
	await expect(page.getByRole('link', { name: cta }).first()).toBeVisible()
	if (launched) {
		await expect(page.getByText('invite-only')).toHaveCount(0)
	} else {
		await expect(page.getByText('invite-only')).toBeVisible()
		await expect(page.getByText('invite-only')).toHaveText(/invite-only/)
	}
	await scrollUntilVisible(page, page.getByRole('heading', { name: 'Templates' }))
	const pricing = page.getByRole('heading', { name: 'Pricing' })
	if (launched) await scrollUntilVisible(page, pricing)
	else await expect(pricing).toHaveCount(0)
	// Back up top, the call to action takes you to sign in.
	await page.getByRole('link', { name: cta }).first().click()
	await expect(page).toHaveURL(/\/sign-in/)
})

test('signed in, / is the home dashboard in the app shell', async ({ page, member: _ }) => {
	await page.goto('/')
	await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toHaveText('Home')
})
