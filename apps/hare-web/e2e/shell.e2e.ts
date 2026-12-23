import type { Locator, Page } from '@playwright/test'
import { createAgent, expect, openSidebar, scrollUntilVisible, test } from './fixtures'
import { CROWDED_AGENTS, crowdedMember } from './seed'

// Named "<org> Organization"; the user button also holds the member's name, so match on the suffix.
const orgSwitcher = (page: Page) => page.getByRole('button', { name: /Organization$/ })
const sidebarTrigger = (page: Page) => page.locator('[data-sidebar="trigger"]')

/** `control` gains a visible outline, ring or border on keyboard focus (drawn on `ring` if given). */
async function expectFocusIndicator(control: Locator, ring = control) {
	const indicator = () =>
		ring.evaluate((el) => {
			const s = getComputedStyle(el)
			return [s.outline, s.boxShadow, s.borderColor].join(' | ')
		})
	await expect(control).not.toBeFocused()
	const unfocused = await indicator()
	await control.focus()
	await expect(control).toBeFocused()
	await expect
		.poll(indicator, { message: `${control.toString()} shows keyboard focus` })
		.not.toBe(unfocused)
}

/** Tab from the last control in an open sheet wraps to the first, and Shift+Tab goes back. */
async function expectFocusTrapped(page: Page, { first, last }: { first: Locator; last: Locator }) {
	await last.focus()
	await page.keyboard.press('Tab')
	await expect(first).toBeFocused()
	await page.keyboard.press('Shift+Tab')
	await expect(last).toBeFocused()
}

test('the shell loads with the home dashboard and the org switcher', async ({
	page,
	member,
	isMobile,
}) => {
	await page.goto('/')
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
	await openSidebar(page, isMobile)
	await expect(page.getByRole('link', { name: 'Home' })).toBeVisible()
	await expect(page.getByRole('link', { name: 'Agents' })).toBeVisible()
	await expect(page.getByRole('link', { name: 'Members' })).toBeVisible()

	// Create a second org, which becomes active, then switch back to the personal one.
	await expect(orgSwitcher(page)).toContainText(member.user.name)
	await orgSwitcher(page).click()
	await page.getByRole('menuitem', { name: 'Create organization' }).click()
	await page.getByLabel('Name').fill('Second org')
	await page
		.getByRole('button', { name: /create/i })
		.last()
		.click()
	await openSidebar(page, isMobile)
	await expect(orgSwitcher(page)).toContainText('Second org')
	await orgSwitcher(page).click()
	await page.getByRole('menuitem', { name: member.user.name }).click()
	await openSidebar(page, isMobile)
	await expect(orgSwitcher(page)).toContainText(member.user.name)
})

test('a long agents list scrolls to its last agent', async ({ page, context }) => {
	// Read-only, so every run shares the one crowded member.
	await context.addCookies([(await crowdedMember()).cookie])
	await page.goto('/agents')
	const agents = page.getByRole('link', { name: /Seeded agent/ })
	await expect(agents).toHaveCount(CROWDED_AGENTS)
	await scrollUntilVisible(page, agents.last())
})

test.describe('keyboard', () => {
	test.describe('desktop', () => {
		test.skip(({ isMobile }) => isMobile, 'the sidebar is a sheet on phones')

		test('Tab walks the desktop shell in order and skips the rail', async ({ page, member }) => {
			await page.goto('/')
			const sidebar = page.locator('[data-slot="sidebar-container"]')
			const stops = [
				orgSwitcher(page),
				...['Home', 'Agents', 'Members', 'Usage', 'Connected apps'].map((name) =>
					sidebar.getByRole('link', { name, exact: true }),
				),
				sidebar.getByRole('button', { name: member.user.email }),
				sidebarTrigger(page),
			]
			for (const stop of stops) {
				await page.keyboard.press('Tab')
				await expect(stop).toBeFocused()
			}
			await expectFocusIndicator(sidebar.getByRole('link', { name: 'Agents', exact: true }))
		})
	})

	test('the org and user menus open with Enter and give focus back on Escape', async ({
		page,
		member,
		isMobile,
	}) => {
		await page.goto('/')
		await openSidebar(page, isMobile)
		for (const [button, item] of [
			[orgSwitcher(page), 'Create organization'],
			[page.getByRole('button', { name: member.user.email }), 'Sign out'],
		] as const) {
			await button.focus()
			await page.keyboard.press('Enter')
			await expect(page.getByRole('menuitem', { name: item })).toBeVisible()
			await expect(page.getByRole('menuitem').first()).toBeFocused()
			await page.keyboard.press('Escape')
			await expect(page.getByRole('menu')).toBeHidden()
			await expect(button).toBeFocused()
		}
	})

	test.describe('phone', () => {
		test.skip(({ isMobile }) => !isMobile, 'the sidebar is only a sheet on phones')

		test('the phone sidebar traps focus and closes on Escape', async ({ page, member }) => {
			await page.goto('/')
			await sidebarTrigger(page).focus()
			await page.keyboard.press('Enter')
			const sheet = page.getByRole('dialog', { name: 'Sidebar' })
			await expect(sheet).toBeVisible()
			await expectFocusTrapped(page, {
				first: orgSwitcher(page),
				last: sheet.getByRole('button', { name: member.user.email }),
			})
			await page.keyboard.press('Escape')
			await expect(sheet).toBeHidden()
		})
	})

	test('chat controls show focus and the configure sheet traps it', async ({ page, member: _ }) => {
		const agentId = await createAgent(page, 'Assistant', 'Keyboard check')
		await page.goto(`/chat/${agentId}`)
		const configure = page.getByRole('button', { name: 'Configure' })
		const composer = page.getByRole('textbox', { name: 'Message' })
		await expect(configure).toBeVisible()
		await expectFocusIndicator(sidebarTrigger(page))
		await expectFocusIndicator(
			composer,
			page.locator('[data-slot="input-group"]').filter({ has: composer }),
		)
		await expectFocusIndicator(configure)

		await page.keyboard.press('Enter')
		const sheet = page.getByRole('dialog', { name: /^Configure/ })
		await expect(sheet).toBeVisible()
		await expect(sheet.locator(':focus')).toHaveCount(1)
		await expectFocusTrapped(page, {
			first: sheet.getByRole('link', { name: 'All settings' }).first(),
			last: sheet.getByRole('button', { name: 'Close' }),
		})
		await page.keyboard.press('Escape')
		await expect(sheet).toBeHidden()
	})

	test('arrow keys move through the settings tabs', async ({ page, member: _ }) => {
		const agentId = await createAgent(page, 'Assistant', 'Tabs check')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Model' }).focus()
		for (const [key, name] of [
			['ArrowRight', 'Chat'],
			['End', 'Webhooks'],
			['ArrowRight', 'Model'],
		]) {
			await page.keyboard.press(key)
			const tab = page.getByRole('tab', { name, exact: true })
			await expect(tab).toBeFocused()
			await expect(tab).toHaveAttribute('aria-selected', 'true')
		}
	})

	// Product bug: these sheets have no Radix Trigger, so closing them drops focus on <body>.
	test.fixme('closing a sheet returns focus to the button that opened it', async ({
		page,
		member: _,
		isMobile,
	}) => {
		const agentId = await createAgent(page, 'Assistant', 'Focus return check')
		await page.goto(`/chat/${agentId}`)
		const openers = [page.getByRole('button', { name: 'Configure' })]
		if (isMobile) openers.push(sidebarTrigger(page))
		for (const opener of openers) {
			await opener.focus()
			await page.keyboard.press('Enter')
			await expect(page.getByRole('dialog')).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(page.getByRole('dialog')).toBeHidden()
			await expect(opener).toBeFocused()
		}
	})
})
