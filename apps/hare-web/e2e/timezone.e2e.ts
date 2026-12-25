import { expect, scrollUntilVisible, test } from './fixtures'

test('UTC can be picked as the spend-day timezone and stays picked', async ({
	page,
	member: _,
}) => {
	await page.goto('/usage')
	const picker = page.getByRole('combobox', { name: 'Spend-day timezone' })
	await scrollUntilVisible(page, picker)
	// Start from another zone, so UTC is a choice made here and not the default.
	for (const zone of ['Asia/Tokyo', 'UTC']) {
		await picker.click()
		await page.getByPlaceholder('Search timezones...').fill(zone)
		await page.getByRole('option', { name: zone, exact: true }).click()
		await expect(picker).toHaveText(zone)
		await expect(picker).toBeEnabled()
	}
	await page.reload()
	await expect(picker).toHaveText('UTC')
})
