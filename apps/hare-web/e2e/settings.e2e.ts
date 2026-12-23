import { createAgent, expect, scrollUntilVisible, test } from './fixtures'

const TABS = ['Model', 'Chat', 'Tools', 'Voice', 'MCP', 'Memory']

test('every settings tab opens, and a save shows the effective values', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	for (const tab of TABS) {
		await page.getByRole('tab', { name: tab }).click()
		await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
		await expect(page.getByRole('tabpanel')).toBeVisible()
		// Each tab's end, and the Save under it, can be scrolled to.
		await scrollUntilVisible(page, page.getByRole('button', { name: 'Save', exact: true }))
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
	}

	await page.getByRole('tab', { name: 'Model' }).click()
	await page.getByLabel('Name').fill('Renamed')
	await page.getByLabel('Daily spend cap (USD)').fill('2.5')
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await scrollUntilVisible(page, save)
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.reload()
	await expect(page.getByRole('heading', { name: 'Renamed settings' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Renamed settings' })).toHaveText('Renamed settings')
	await expect(page.getByLabel('Name')).toHaveValue('Renamed')
	await expect(page.getByLabel('Daily spend cap (USD)')).toHaveValue('2.5')
})

test('a zero spend cap stops the next turn', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByLabel('Daily spend cap (USD)').fill('0')
	const save = page.getByRole('button', { name: 'Save' })
	await scrollUntilVisible(page, save)
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.goto(`/chat/${agentId}`)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	const box = page.getByRole('textbox', { name: 'Message' })
	await box.fill('hi')
	await box.press('Enter')
	await expect(page.getByText('could not answer')).toBeVisible()
	await expect(page.getByText('Hello from Hare.')).toBeHidden()
	await expect(page.getByText("This agent's daily spend cap is reached.")).toBeVisible()
	await expect(page.getByRole('button', { name: 'Details' })).toHaveCount(0)
})

test('voice key terms are added, removed, and saved with the effective count shown', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Voice' }).click()
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await scrollUntilVisible(page, save)
	await expect(
		page.getByText('Effective: no key terms — default speech recognition.'),
	).toBeVisible()

	await page.getByRole('button', { name: 'Add key term' }).click()
	await expect(page.getByText('Key term cannot be empty.')).toBeVisible()
	await expect(save).toBeDisabled()
	await page.getByLabel('Key term 1', { exact: true }).fill('Nova-3')
	await page.getByRole('button', { name: 'Add key term' }).click()
	await page.getByLabel('Key term 2', { exact: true }).fill('Hare')
	await expect(page.getByText('Effective: 2 key terms sent to speech recognition.')).toBeVisible()

	await page.getByRole('button', { name: 'Remove key term 2' }).click()
	await expect(page.getByText('Effective: 1 key term sent to speech recognition.')).toBeVisible()
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.reload()
	await page.getByRole('tab', { name: 'Voice' }).click()
	await expect(page.getByLabel('Key term 1', { exact: true })).toHaveValue('Nova-3')
	await expect(page.getByText('Effective: 1 key term sent to speech recognition.')).toBeVisible()
})

test('an existing agent opens as a full chat, and Configure opens in a sheet', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/chat/${agentId}`)
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
	await expect(page.getByRole('group', { name: 'Agent' })).toBeHidden()

	await page.getByRole('button', { name: 'Configure' }).click()
	const sheet = page.getByRole('dialog')
	await expect(sheet.getByRole('group', { name: 'Agent' }).getByLabel('Name')).toBeVisible()
	// Closing the sheet returns to the chat, which stays usable.
	await page.keyboard.press('Escape')
	await expect(sheet).toBeHidden()
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
})

test('mobile settings header collapses secondary actions and wraps all tabs without clipping', async ({
	page,
	member: _,
}) => {
	await page.setViewportSize({ width: 390, height: 844 })
	const agentId = await createAgent(page, 'Assistant', 'Tern')
	await page.goto(`/settings/${agentId}`)

	await expect(page.getByRole('heading', { name: 'Tern settings' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Tern settings' })).toHaveText('Tern settings')
	// No horizontal overflow at 390px: the document does not scroll sideways.
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(390)
	await expect(page.getByRole('link', { name: 'Chat' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Export' })).toBeHidden()
	await expect(page.getByRole('button', { name: 'Import agent' })).toBeHidden()

	await page.getByRole('button', { name: 'More actions' }).click()
	await expect(page.getByRole('menuitem', { name: 'Export' })).toBeVisible()
	await page.getByRole('menuitem', { name: 'Import agent' }).click()
	await expect(page.getByRole('dialog', { name: 'Import agent' })).toBeVisible()
	await page.keyboard.press('Escape')

	for (const tab of [
		'Model',
		'Chat',
		'Tools',
		'Voice',
		'MCP',
		'Sub-agents',
		'Schedules',
		'Memory',
		'Webhooks',
	]) {
		const tabEl = page.getByRole('tab', { name: tab })
		await expect(tabEl).toBeVisible()
		const box = await tabEl.boundingBox()
		expect(box).not.toBeNull()
		expect(box!.x + box!.width).toBeLessThanOrEqual(390)
	}
})

test.describe('settings error resilience', () => {
	test.use({ allowConsoleErrors: true })

	test('unknown agent settings route shows graceful error component instead of generic hard error', async ({
		page,
		member: _,
	}) => {
		await page.goto('/settings/agent_does_not_exist')
		await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
		await expect(page.getByText('Could not open agent settings')).toBeVisible()
		await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
		await expect(page.getByRole('link', { name: 'Back to agents' })).toBeVisible()
	})

	test('connect-token failure in Schedules or Memory tabs stays inline without crashing settings', async ({
		page,
		member: _,
	}) => {
		const agentId = await createAgent(page)
		await page.route(`**/api/v1/**/agents/${agentId}/connect-token`, (route) =>
			route.fulfill({
				status: 429,
				contentType: 'application/json',
				body: JSON.stringify({ error: 'TOO_MANY_REQUESTS', message: 'Rate limit exceeded' }),
			}),
		)

		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Schedules' }).click()
		await expect(page.getByText('Could not load scheduled tasks')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()

		await page.getByRole('tab', { name: 'Memory' }).click()
		await expect(page.getByText('Could not load memory')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
	})

	test('navigating to All settings does not log out or hard-error when /api/v1/admin/me or /api/auth/get-session fails transiently', async ({
		page,
		member: _,
	}) => {
		const agentId = await createAgent(page)
		await page.goto(`/chat/${agentId}`)
		await page.route('**/api/v1/admin/me', (route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: 'INTERNAL_SERVER_ERROR', message: 'Transient error' }),
			}),
		)
		await page.route('**/api/auth/get-session', (route) =>
			route.fulfill({
				status: 429,
				contentType: 'application/json',
				body: JSON.stringify({ message: 'Rate limit exceeded' }),
			}),
		)

		await page.getByRole('button', { name: 'Configure' }).click()
		await page.getByRole('link', { name: 'All settings' }).first().click()
		await expect(page).toHaveURL(new RegExp(`/settings/${agentId}$`))
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
	})
})
