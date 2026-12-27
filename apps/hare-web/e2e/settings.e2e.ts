import { createAgent, expect, scrollUntilVisible, test } from './fixtures'

const PAGES = ['Basics', 'Chat', 'Tools', 'Voice', 'MCP', 'Sub-agents', 'Schedules']

test('every settings page opens, search narrows them, and a save shows the effective values', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	for (const title of PAGES) {
		await expect(page.getByRole('heading', { name: title, level: 2 })).toBeVisible()
	}

	// Search keeps Basics on screen and narrows the other pages to what matches.
	await page.getByLabel('Search settings').fill('temperature')
	await expect(page.getByRole('spinbutton', { name: 'Temperature' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Voice', level: 2 })).toBeHidden()
	await page.getByLabel('Search settings').fill('')

	await page.locator('#section-basics-agent').getByLabel('Name').fill('Renamed')
	await page.getByRole('spinbutton', { name: 'Daily spend cap (USD)' }).fill('2.5')
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await scrollUntilVisible(page, save)
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.reload()
	await expect(page.getByRole('heading', { name: 'Renamed settings' })).toBeVisible()
	await expect(page.locator('#section-basics-agent').getByLabel('Name')).toHaveValue('Renamed')
	await expect(page.getByRole('spinbutton', { name: 'Daily spend cap (USD)' })).toHaveValue('2.5')
})

test('a zero spend cap stops the next turn', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('spinbutton', { name: 'Daily spend cap (USD)' }).fill('0')
	const save = page.getByRole('button', { name: 'Save', exact: true })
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

test('an existing agent opens as a full chat, and Configure opens in a sheet', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/chat/${agentId}`)
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()

	await page.getByRole('button', { name: 'Configure' }).click()
	const sheet = page.getByRole('dialog')
	await expect(sheet.locator('#section-basics-agent').getByLabel('Name')).toBeVisible()
	await expect(sheet.getByRole('heading', { name: 'Basics', level: 2 })).toBeVisible()
})

test('a phone gets one scroller, no horizontal overflow, and a save bar that persists a change', async ({
	page,
	member: _,
	isMobile,
}) => {
	test.skip(!isMobile, 'phone layout only')
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await expect(page.locator('#section-basics-agent').getByLabel('Name')).toBeVisible()

	// One scroller: the document scrolls the page, and nothing but a text box scrolls on its own.
	const scroll = await page.evaluate(() => {
		const main = document.querySelector('main')
		const nested = main
			? [...main.querySelectorAll('*')].filter((element) => {
					if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
						return false
					}
					const style = getComputedStyle(element)
					return (
						/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1
					)
				}).length
			: -1
		return {
			nested,
			documentScrolls: document.documentElement.scrollHeight > window.innerHeight,
			overflowX: document.documentElement.scrollWidth - window.innerWidth,
		}
	})
	expect(scroll.nested).toBe(0)
	expect(scroll.documentScrolls).toBe(true)
	expect(scroll.overflowX).toBeLessThanOrEqual(0)

	// The sticky save bar stays on screen at the end of a long page, and persists what was typed.
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await page.locator('#section-basics-agent').getByLabel('Name').fill('Scrolled')
	await expect(page.getByText('Unsaved changes')).toBeVisible()
	const viewport = page.viewportSize() ?? { width: 390, height: 844 }
	await page.mouse.move(viewport.width / 2, viewport.height / 2)
	for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 600)
	await expect(save).toBeInViewport()
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.reload()
	await expect(page.locator('#section-basics-agent').getByLabel('Name')).toHaveValue('Scrolled')
})
