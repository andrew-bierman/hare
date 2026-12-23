import { expect, openSidebar, scrollUntilVisible, test } from './fixtures'
import { CROWDED_AGENTS, crowdedMember } from './seed'
import type { Page, TestInfo } from '@playwright/test'

const VIEWPORTS = [
	{ name: 'phone-375', width: 375, height: 740 },
	{ name: 'mobile-390', width: 390, height: 844 },
	{ name: 'desktop-1280', width: 1280, height: 800 },
]

/** Interactive controls whose centre point is covered by some other element. */
async function occluded(page: Page) {
	return page.evaluate(() => {
		const out: string[] = []
		for (const el of document.body.querySelectorAll(
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [role="switch"], [role="combobox"], [role="tab"]',
		)) {
			if (el.closest('[aria-hidden="true"], .sr-only')) continue
			const style = getComputedStyle(el)
			if (
				style.display === 'none' ||
				style.visibility === 'hidden' ||
				style.opacity === '0' ||
				style.pointerEvents === 'none'
			)
				continue
			const r = el.getBoundingClientRect()
			if (r.width <= 1 || r.height <= 1) continue
			// Inline links wrap across lines, so sample each painted fragment (getClientRects)
			// rather than the union rect: the control is occluded only if no fragment's centre
			// lands on it (or one of its descendants).
			const fragments = Array.from(el.getClientRects()).filter((f) => f.width > 1 && f.height > 1)
			if (fragments.length === 0) continue
			let coveredBy: Element | null = null
			let hit = false
			for (const f of fragments) {
				for (const fx of [0.5, 0.25, 0.75]) {
					const cx = f.left + f.width * fx
					const cy = f.top + f.height / 2
					if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue
					const top = document.elementFromPoint(cx, cy)
					if (top && (top === el || el.contains(top))) {
						hit = true
						break
					}
					if (!coveredBy && top) coveredBy = top
				}
				if (hit) break
			}
			if (hit || !coveredBy) continue
			out.push(
				`${el.tagName.toLowerCase()}(${el.textContent?.trim().slice(0, 24)}) covered by ${coveredBy.tagName.toLowerCase()}`,
			)
		}
		return out.slice(0, 8)
	})
}

async function horizontalOverflow(page: Page) {
	return page.evaluate(() => ({
		scrollWidth: document.scrollingElement?.scrollWidth ?? document.documentElement.scrollWidth,
		innerWidth,
	}))
}

type FocusStop = { name: string; visible: boolean }

async function describeFocus(page: Page): Promise<FocusStop | null> {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null
		if (!el || el === document.body) return null
		// Only interactive controls count: focusable chart wrappers etc. are not controls.
		const interactive =
			el.matches('a[href], button, input, select, textarea') ||
			['switch', 'combobox', 'tab', 'menuitem', 'link', 'button'].includes(el.getAttribute('role') ?? '')
		if (!interactive) return null
		const style = getComputedStyle(el)
		return {
			name: el.getAttribute('aria-label')?.trim() || el.textContent?.trim().slice(0, 40) || el.tagName.toLowerCase(),
			visible: style.outlineStyle !== 'none' || style.boxShadow !== 'none',
		}
	})
}

async function tabStops(page: Page, count: number): Promise<FocusStop[]> {
	const stops: FocusStop[] = []
	for (let i = 0; i < count; i++) {
		await page.keyboard.press('Tab')
		const stop = await describeFocus(page)
		if (stop) stops.push(stop)
	}
	return stops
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
	await page
		.getByRole('button', { name: new RegExp(member.user.name) })
		.first()
		.click()
	await page.getByRole('menuitem', { name: 'Create organization' }).click()
	await page.getByLabel('Name').fill('Second org')
	await page
		.getByRole('button', { name: /create/i })
		.last()
		.click()
	await openSidebar(page, isMobile)
	const switcher = page.getByRole('button', { name: /Second org/ }).first()
	await expect(switcher).toBeVisible()
	await switcher.click()
	await page.getByRole('menuitem', { name: member.user.name }).click()
	await openSidebar(page, isMobile)
	await expect(
		page.getByRole('button', { name: new RegExp(member.user.name) }).first(),
	).toBeVisible()
})

test('a long agents list scrolls to its last agent', async ({ page, context }) => {
	// Read-only, so every run shares the one crowded member.
	await context.addCookies([(await crowdedMember()).cookie])
	await page.goto('/agents')
	const agents = page.getByRole('link', { name: /Seeded agent/ })
	await expect(agents).toHaveCount(CROWDED_AGENTS)
	await scrollUntilVisible(page, agents.last())
})

test.describe('shell fits and is keyboard-navigable', () => {
	test.skip(({ isMobile }) => isMobile, 'sets its own viewports; runs once, on the desktop project')

	for (const vp of VIEWPORTS) {
		test(`shell controls are unoccluded, overflow-free and Tab-reachable at ${vp.name} (${vp.width}px)`, async ({
			page,
			member: _,
		}, testInfo: TestInfo) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			await page.goto('/')
			await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
			await openSidebar(page, vp.width < 768)
			await expect(page.getByRole('link', { name: 'Home' })).toBeVisible()
			await expect(page.getByRole('link', { name: 'Agents' })).toBeVisible()
			await expect(page.getByRole('link', { name: 'Members' })).toBeVisible()
			const overflow = await horizontalOverflow(page)
			expect(
						overflow.scrollWidth,
					`${vp.name}: document.scrollingElement.scrollWidth (${overflow.scrollWidth}) exceeds innerWidth (${overflow.innerWidth})`,
				).toBeLessThanOrEqual(overflow.innerWidth)
			expect(await occluded(page), `${vp.name}: shell controls are occluded`).toEqual([])
			const shot = await page.screenshot({ fullPage: false })
			await testInfo.attach(`shell-${vp.name}`, { body: shot, contentType: 'image/png' })
			// Keyboard: Tab reaches the shell controls in order, with a visible focus indicator.
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
			const stops = await tabStops(page, 12)
			expect(stops.length, `${vp.name}: Tab should reach at least 4 controls`).toBeGreaterThanOrEqual(4)
			expect(new Set(stops.map((s) => s.name)).size, `${vp.name}: Tab must not be trapped`).toBeGreaterThanOrEqual(4)
			expect(stops.every((s) => s.visible), `${vp.name}: every focused control must show a focus indicator`).toBe(true)
			expect(
				stops.some((s) => /Toggle Sidebar|Home|Agents|Members/.test(s.name)),
				`${vp.name}: Tab should reach a shell control: ${stops.map((s) => s.name).join(' -> ')}`,
			).toBe(true)
		})
	}
})
