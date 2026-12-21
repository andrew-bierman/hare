import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { claimMember, type Member } from './seed'

export { expect }

export const test = base.extend<{ member: Member }>({
	// Navigations wait for the network to settle: a click before hydration does nothing.
	page: async ({ page }, use) => {
		const goto = page.goto.bind(page)
		const reload = page.reload.bind(page)
		page.goto = (url, options) => goto(url, { waitUntil: 'networkidle', ...options })
		page.reload = (options) => reload({ waitUntil: 'networkidle', ...options })
		await use(page)
	},
	// A fresh signed-in member (own org, credit) per test, with the session cookie set.
	member: async ({ context }, use) => {
		const member = await claimMember()
		await context.addCookies([member.cookie])
		await use(member)
	},
})

/** Creates an agent from a template through the New agent dialog and opens its chat. */
export async function createAgent(page: Page, template = 'Assistant', name = template) {
	await page.goto('/agents')
	await page.getByRole('button', { name: 'New agent' }).first().click()
	const dialog = page.getByRole('dialog')
	await dialog.getByText(template, { exact: true }).click()
	await dialog.getByLabel('Name').fill(name)
	await dialog.getByRole('button', { name: 'Create agent' }).click()
	await expect(dialog).toBeHidden()
	await page.waitForURL(/\/chat\/agent_/)
	const viewport = page.viewportSize()
	if (viewport && viewport.width < 768) {
		await page.getByRole('tab', { name: 'Chat' }).click()
	}
	return new URL(page.url()).pathname.split('/').pop() as string
}

/**
 * Scrolls the way a person does (wheel over the content, never scrollIntoView, which also moves
 * overflow-hidden boxes) until `target` is in the viewport, and fails if it never gets there. A
 * negative `step` scrolls up.
 */
export async function scrollUntilVisible(page: Page, target: Locator, from?: Locator, step = 400) {
	const box = from ? await from.boundingBox() : null
	const viewport = page.viewportSize() ?? { width: 800, height: 600 }
	await page.mouse.move(
		box ? box.x + box.width / 2 : viewport.width / 2,
		box ? box.y + box.height / 2 : viewport.height / 2,
	)
	for (let i = 0; i < 40 && !(await isInViewport(target)); i++) {
		await page.mouse.wheel(0, step)
		await page.waitForTimeout(50)
	}
	await expect(target).toBeInViewport()
}

async function isInViewport(target: Locator) {
	return target.evaluate(
		(el) =>
			new Promise<boolean>((resolve) => {
				const observer = new IntersectionObserver(([entry]) => {
					observer.disconnect()
					resolve(entry.intersectionRatio > 0)
				})
				observer.observe(el)
			}),
	)
}

/** The sidebar is a sheet on phones: open it before using what it holds. */
export async function openSidebar(page: Page, isMobile: boolean) {
	if (!isMobile) return
	const sheet = page.getByRole('dialog', { name: 'Sidebar' })
	// The sheet may already be opening (it stays open after some actions), so retry rather than toggle twice.
	await expect(async () => {
		if (await sheet.isVisible()) return
		await page.getByRole('button', { name: 'Toggle Sidebar' }).first().click({ timeout: 2_000 })
		await expect(sheet).toBeVisible({ timeout: 2_000 })
	}).toPass()
}
