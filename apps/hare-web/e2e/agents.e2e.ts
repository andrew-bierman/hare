import { expect, scrollUntilVisible, test } from './fixtures'

test('every template creates an agent, and the dialog works on a phone', async ({
	page,
	member: _,
}) => {
	await page.goto('/agents')
	await page.getByRole('button', { name: 'New agent' }).first().click()
	const dialog = page.getByRole('dialog')
	const options = dialog.getByRole('radio')
	await expect(options.first()).toBeVisible()
	const templates = await dialog
		.locator('label[for^="template-"] [data-slot=field-label]')
		.allTextContents()
	expect(templates.length).toBeGreaterThan(0)
	// The fields scroll inside the dialog; Create agent stays on screen.
	await expect(dialog.getByRole('button', { name: 'Create agent' })).toBeInViewport()
	await scrollUntilVisible(page, options.last(), options.first())
	// The model picker lists the catalog (seeded as the hourly refresh writes it), never an empty list.
	await dialog.getByRole('combobox').click()
	await expect(page.getByRole('option').first()).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(page.getByRole('option')).toHaveCount(0)

	for (const template of templates) {
		if (!(await dialog.isVisible()))
			await page.getByRole('button', { name: 'New agent' }).first().click()
		await dialog.getByText(template, { exact: true }).click()
		await dialog.getByLabel('Name').fill(`My ${template}`)
		await dialog.getByRole('button', { name: 'Create agent' }).click()
		await expect(dialog).toBeHidden()
		await expect(page.getByRole('link', { name: new RegExp(`My ${template}`) })).toBeVisible()
	}
})
