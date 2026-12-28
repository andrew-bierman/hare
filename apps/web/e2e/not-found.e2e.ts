import { expect, test } from '@playwright/test'

test('unknown routes show the branded 404 page with a link home', async ({ page }) => {
	await page.goto('/definitely-not-a-page')
	await expect(page.getByText('Page not found')).toBeVisible()
	await expect(page.getByText('Page not found')).toHaveText('Page not found')
	await expect(page.getByText('Something went wrong')).toHaveCount(0)
	const homeLink = page.getByRole('link', { name: 'Go home' })
	await expect(homeLink).toBeVisible()
	await expect(homeLink).toHaveCount(1)
	await homeLink.click()
	await expect(page).toHaveURL(/\/$/)
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})
