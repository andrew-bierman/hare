import AxeBuilder from '@axe-core/playwright'
import type { BrowserContext, Page } from '@playwright/test'
import { createAgent, expect, test } from './fixtures'
import { busyMember } from './seed'

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

/** Read-only, so every run shares the one busy member. */
async function openBusyHome(page: Page, context: BrowserContext) {
	await context.addCookies([(await busyMember()).cookie])
	await page.goto('/')
}

test('home leads with live runs and activity, and ends with spend', async ({ page, context }) => {
	await openBusyHome(page, context)
	const live = section(page, 'Running now')
	await expect(live).toContainText('1 live')
	await expect(live.getByRole('link', { name: 'Seeded agent 1' })).toBeVisible()

	const recent = section(page, 'Recent runs')
	await expect(recent).toContainText('Failed · Webhook')
	await expect(recent).toContainText('Completed · Chat · 6 tool calls')
	await expect(section(page, 'Top agents')).toContainText('5 runs')
	const tools = section(page, 'Tools and MCP')
	await expect(tools).toContainText('MCP · github')
	await expect(tools).toContainText('25% failed')
	await expect(section(page, 'Schedules and webhooks')).toContainText('Last delivery accepted')

	const spend = page.getByRole('link', { name: /^Spend/ })
	await expect(spend).toContainText('$10.00 balance')
	const top = async (box: Promise<{ y: number } | null>) => (await box)?.y ?? Number.NaN
	expect(await top(live.boundingBox())).toBeLessThan(await top(recent.boundingBox()))
	// Runs on an org's own keys cost nothing, so use shows without any spend.
	await expect(section(page, 'Agents')).toContainText('1d ago')
	expect(await top(section(page, 'Agents').boundingBox())).toBeLessThan(
		await top(spend.boundingBox()),
	)
})

test('the Failed filter lists only the failures', async ({ page, context }) => {
	await openBusyHome(page, context)
	const recent = section(page, 'Recent runs')
	await recent.getByRole('button', { name: 'Failed (1)' }).click()
	await expect(recent).toContainText('Failed · Webhook')
	await expect(recent.getByRole('listitem')).toHaveCount(1)
})

test('the time range changes the activity figures', async ({ page, context }) => {
	await openBusyHome(page, context)
	const range = page.getByRole('radiogroup', { name: 'Time range' })
	await expect(range.getByRole('radio', { name: '7 days' })).toBeChecked()
	const read = page.waitForResponse((res) => res.url().includes('/activity?days=30'))
	await range.getByRole('radio', { name: '30 days' }).click()
	expect((await read).status()).toBe(200)
	await expect(range.getByRole('radio', { name: '30 days' })).toBeChecked()
})

test('home fits phones and desktops and has no serious accessibility problems', async ({
	page,
	context,
	isMobile,
}) => {
	test.skip(isMobile, 'sets its own viewport sizes')
	for (const width of [375, 1280]) {
		await page.setViewportSize({ width, height: 844 })
		await openBusyHome(page, context)
		await expect(section(page, 'Recent runs')).toBeVisible()
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			width,
		)
		const { violations } = await new AxeBuilder({ page }).analyze()
		expect(
			violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
			`at ${width}px`,
		).toEqual([])
	}
})

test('a new org is asked to create an agent, then told where its runs will show', async ({
	page,
	member: _,
}) => {
	await page.goto('/')
	await expect(page.getByText('No agents yet')).toBeVisible()
	await createAgent(page, 'Assistant', 'First')
	await page.goto('/')
	await expect(page.getByText('No runs yet')).toBeVisible()
	await expect(section(page, 'Agents').getByRole('link', { name: 'First' })).toBeVisible()
})
