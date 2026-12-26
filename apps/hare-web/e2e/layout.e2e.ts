import { mkdirSync, writeFileSync } from 'node:fs'
import type { Locator, Page, TestInfo } from '@playwright/test'
import {
	agentPath,
	callApi,
	createAgent,
	expect,
	GATED_WORKFLOW,
	openSidebar,
	saveWorkflows,
	test,
} from './fixtures'

// Every signed-in screen must fit its viewport: no sideways scroll and no element sticking out. Also
// saves a screenshot per screen and width (attached to the report) so layouts can be looked at.
const WIDTHS = [
	{ name: 'phone', width: 375, height: 740 },
	{ name: 'mobile-390', width: 390, height: 844 },
	{ name: 'tablet', width: 820, height: 1100 },
	{ name: 'desktop', width: 1280, height: 800 },
]

/** Visible interactive/text elements whose bounding boxes overlap each other (excluding ancestor/descendant and intentional overlays). */
async function overlapping(page: Page) {
	return page.evaluate(() => {
		const selectors =
			'a, button, input, select, textarea, [role="switch"], [role="combobox"], [data-slot="badge"], h1, h2, h3, label'
		const els = Array.from(document.body.querySelectorAll(selectors)).filter((el) => {
			if (
				el.closest(
					'[aria-hidden="true"], .sr-only, [data-slot="sheet-content"], [data-slot="dialog-content"]',
				)
			) {
				return false
			}
			const style = getComputedStyle(el)
			if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')
				return false
			if (style.position === 'fixed' || style.position === 'absolute') return false
			const r = el.getBoundingClientRect()
			return r.width > 1 && r.height > 1
		})
		const boxes = els.map((el) => ({ el, r: el.getBoundingClientRect() }))
		const hits: string[] = []
		const describe = (el: Element) => {
			const tag = el.tagName.toLowerCase()
			const text = (el.textContent ?? '').trim().slice(0, 24)
			return text ? `${tag}("${text}")` : tag
		}
		for (let i = 0; i < boxes.length && hits.length < 8; i++) {
			const a = boxes[i]
			for (let j = i + 1; j < boxes.length && hits.length < 8; j++) {
				const b = boxes[j]
				if (a.el.contains(b.el) || b.el.contains(a.el)) continue
				// The settings save bar sticks over the form scrolling behind it; its own controls must not overlap.
				if (a.el.closest('.sticky.bottom-0') !== b.el.closest('.sticky.bottom-0')) continue
				const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left)
				const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
				if (ox > 2 && oy > 2) {
					hits.push(
						`${describe(a.el)} overlaps ${describe(b.el)} (${Math.round(ox)}x${Math.round(oy)}px)`,
					)
				}
			}
		}
		return hits
	})
}

/** Elements whose box extends past the right edge of the viewport (excluding intentional scrollers). */
async function overflowing(page: Page) {
	return page.evaluate(() => {
		const limit = document.documentElement.clientWidth
		const out: string[] = []
		const clipped = (el: Element) => {
			for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
				const o = getComputedStyle(p).overflowX
				if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true
			}
			return false
		}
		for (const el of document.body.querySelectorAll('*')) {
			const r = el.getBoundingClientRect()
			if (r.width === 0 || r.height === 0) continue
			if (r.right > limit + 1 && !clipped(el)) {
				const cls = typeof el.className === 'string' ? el.className.slice(0, 60) : ''
				out.push(`${el.tagName.toLowerCase()}.${cls} right=${Math.round(r.right)} > ${limit}`)
			}
		}
		return {
			scrollWidth: document.documentElement.scrollWidth,
			clientWidth: limit,
			elements: out.slice(0, 8),
		}
	})
}

/** Interactive controls whose centre point is covered by some other element (occluded). */
async function occluded(page: Page) {
	return page.evaluate(() => {
		const selectors =
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [role="switch"], [role="combobox"], [role="tab"]'
		const out: string[] = []
		for (const el of document.body.querySelectorAll(selectors)) {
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
			// Points scrolled out of a sideways scroller are off screen, not covered.
			const scroller = el.closest('.overflow-x-auto')?.getBoundingClientRect()
			let coveredBy: Element | null = null
			let hit = false
			for (const f of fragments) {
				for (const fx of [0.5, 0.25, 0.75]) {
					const cx = f.left + f.width * fx
					const cy = f.top + f.height / 2
					if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue
					if (scroller && (cx < scroller.left || cx > scroller.right)) continue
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
			// Behind the sticky save bar only until the form is scrolled.
			const stickyBar = coveredBy.closest('.sticky.bottom-0')
			if (stickyBar && !stickyBar.contains(el)) continue
			const text = (el.textContent ?? '').trim().slice(0, 24)
			const cover = (coveredBy.textContent ?? '').trim().slice(0, 24)
			out.push(
				`${el.tagName.toLowerCase()}(${text}) covered by ${coveredBy.tagName.toLowerCase()}(${cover})`,
			)
		}
		return out.slice(0, 8)
	})
}

/** The brief's overflow rule, on the scrolling element itself: no sideways scroll at all. */
async function horizontalOverflow(page: Page) {
	return page.evaluate(() => ({
		scrollWidth: document.scrollingElement?.scrollWidth ?? document.documentElement.scrollWidth,
		innerWidth,
	}))
}

/**
 * Each control is inside the viewport and is what a click at the centre of its (first) line hits.
 * Doesn't scroll: these controls must be reachable as the screen stands. Polls, so sheets can finish
 * sliding in.
 */
async function expectReachable(label: string, controls: Record<string, Locator>) {
	for (const [name, control] of Object.entries(controls)) {
		await expect(control, `${label}: ${name}`).toBeVisible()
		await expect
			.poll(
				() =>
					control.evaluate((el) => {
						const r = el.getBoundingClientRect()
						if (
							r.left < -1 ||
							r.top < -1 ||
							r.right > innerWidth + 1 ||
							r.bottom > innerHeight + 1
						) {
							const box = [r.left, r.top, r.right, r.bottom].map(Math.round)
							return `outside the ${innerWidth}x${innerHeight} viewport: ${box.join(', ')}`
						}
						// A link that wraps has a box per line, and the middle of them all can miss its text.
						const line = el.getClientRects()[0]
						const top = document.elementFromPoint(
							line.left + line.width / 2,
							line.top + line.height / 2,
						)
						if (top && el.contains(top)) return 'reachable'
						return `covered by ${top ? `<${top.tagName.toLowerCase()} class="${top.getAttribute('class')?.slice(0, 80)}">` : 'nothing'}`
					}),
				{ message: `${label}: ${name} can be clicked` },
			)
			.toBe('reachable')
	}
}

/** No two of the visible matches overlap, whatever their position (unlike `overlapping`). */
async function expectApart(label: string, controls: Locator) {
	const hits = await controls.evaluateAll((els) => {
		const boxes = els
			.map((el) => ({
				name: el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 24),
				r: el.getBoundingClientRect(),
			}))
			.filter(({ r }) => r.width > 1 && r.height > 1)
		return boxes.flatMap((a, i) =>
			boxes
				.slice(i + 1)
				.filter(
					(b) =>
						Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 &&
						Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1,
				)
				.map((b) => `"${a.name}" overlaps "${b.name}"`),
		)
	})
	expect(hits, `${label}: controls overlap`).toEqual([])
}

async function check(page: Page, testInfo: TestInfo, label: string) {
	await page.waitForLoadState('networkidle')
	const shot = await page.screenshot({ fullPage: false })
	await testInfo.attach(label, { body: shot, contentType: 'image/png' })
	// Optional: write the screens to a folder to look at them (Playwright clears test-results/).
	const dir = process.env.LAYOUT_SHOTS
	if (dir) {
		mkdirSync(dir, { recursive: true })
		writeFileSync(`${dir}/${label}.png`, shot)
	}
	const result = await overflowing(page)
	expect(
		result.scrollWidth,
		`${label}: page scrolls sideways (${result.scrollWidth} > ${result.clientWidth}). ${result.elements.join(' | ')}`,
	).toBeLessThanOrEqual(result.clientWidth + 1)
	expect(result.elements, `${label}: elements stick out of the viewport`).toEqual([])
	const overflow = await horizontalOverflow(page)
	expect(
		overflow.scrollWidth,
		`${label}: document.scrollingElement.scrollWidth (${overflow.scrollWidth}) exceeds innerWidth (${overflow.innerWidth})`,
	).toBeLessThanOrEqual(overflow.innerWidth)
	const covered = await occluded(page)
	expect(covered, `${label}: interactive controls are occluded`).toEqual([])
	const overlaps = await overlapping(page)
	expect(overlaps, `${label}: elements overlap`).toEqual([])
}

test.describe('layout fits every viewport', () => {
	test.skip(({ isMobile }) => isMobile, 'sets its own viewports; runs once, on the desktop project')

	for (const vp of WIDTHS) {
		test(`signed-in screens at ${vp.name} (${vp.width}px)`, async ({
			page,
			member: _,
		}, testInfo) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			const agentId = await createAgent(page, 'Assistant', 'Layout check')

			const screens: [string, string][] = [
				['home', '/'],
				['agents', '/agents'],
				['members', '/members'],
				['usage', '/usage'],
				['connected-apps', '/connected-apps'],
				['account', '/account'],
				['chat', `/chat/${agentId}`],
				['setup', `/chat/${agentId}?setup=1`],
				['settings', `/settings/${agentId}`],
			]
			const failures: string[] = []
			for (const [name, path] of screens) {
				await page.goto(path)
				try {
					await check(page, testInfo, `${name}-${vp.name}`)
				} catch (error) {
					failures.push((error as Error).message ?? name)
				}
			}
			// The configure sheet over a chat.
			await page.goto(`/chat/${agentId}`)
			await page.getByRole('button', { name: 'Configure' }).click()
			const sheet = page.getByRole('dialog', { name: /^Configure/ })
			await expect(sheet).toBeVisible()
			await sheet.evaluate((el) =>
				Promise.all(
					el
						.getAnimations()
						.filter((a) => Number.isFinite(a.effect?.getComputedTiming().iterations ?? 1))
						.map((a) => a.finished),
				),
			)
			try {
				await check(page, testInfo, `configure-sheet-${vp.name}`)
			} catch (error) {
				failures.push((error as Error).message ?? 'configure sheet')
			}
			expect(failures, failures.join('\n')).toEqual([])
		})
	}

	for (const width of [390, 768, 1440])
		for (const colorScheme of ['light', 'dark'] as const) {
			test(`workflow screens at ${width}px, in ${colorScheme}`, async ({
				page,
				member: _,
			}, testInfo) => {
				await page.emulateMedia({ colorScheme })
				await page.setViewportSize({ width, height: 900 })
				const agentId = await createAgent(page, 'Assistant', 'Workflow layout check')
				await page.goto(`/workflows/${agentId}`)
				await expect(page.getByText('No workflows', { exact: true })).toBeVisible()
				await check(page, testInfo, `workflows-empty-${width}-${colorScheme}`)

				await saveWorkflows({ page, agentId, workflows: [GATED_WORKFLOW] })
				await page.goto(`/workflows/${agentId}`)
				// Nothing in this input gives a line a place to break.
				await page.getByLabel('Input', { exact: true }).fill('unbroken'.repeat(40))
				await page.getByRole('button', { name: 'Run', exact: true }).click()
				await expect(page.getByRole('region', { name: 'Approval approve' })).toBeVisible()
				await check(page, testInfo, `workflow-run-${width}-${colorScheme}`)

				await page.goto(`/settings/${agentId}`)
				await page.getByRole('tab', { name: 'Automations' }).click()
				for (const step of ['draft', 'approve', 'send'])
					await page.getByRole('button', { name: `Advanced options for ${step}` }).click()
				await check(page, testInfo, `workflow-editor-${width}-${colorScheme}`)
			})
		}

	test('the paused chat and its settings fit, light and dark', async ({
		page,
		member: _,
	}, testInfo) => {
		const agentId = await createAgent(page, 'Assistant', 'Paused layout check')
		const paused = await callApi({
			request: page.request,
			method: 'PUT',
			path: `${await agentPath(page, agentId)}/paused`,
			data: { paused: true },
		})
		expect(paused.status).toBe(200)
		for (const colorScheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme })
			for (const width of [390, 768, 1440]) {
				await page.setViewportSize({ width, height: 900 })
				for (const [name, path] of [
					['paused-chat', `/chat/${agentId}`],
					['paused-settings', `/settings/${agentId}`],
				] as const) {
					await page.goto(path)
					await expect(page.getByText('This agent is paused')).toBeVisible()
					await check(page, testInfo, `${name}-${width}-${colorScheme}`)
				}
			}
		}
	})

	test('settings tabs do not overflow or overlap at 390px', async ({
		page,
		member: _,
	}, testInfo) => {
		await page.setViewportSize({ width: 390, height: 844 })
		const agentId = await createAgent(page, 'Assistant', 'Settings tabs check')
		await page.goto(`/settings/${agentId}`)
		const tabNames = ['General', 'Capabilities', 'Voice', 'Automations']
		const failures: string[] = []
		for (const name of tabNames) {
			await page.getByRole('tab', { name, exact: true }).click()
			// Every group open, so the fields inside are measured too.
			for (const group of await page.locator('[data-advanced-group] > button').all())
				await group.click()
			try {
				await check(page, testInfo, `settings-${name.toLowerCase()}-390`)
			} catch (error) {
				failures.push((error as Error).message ?? name)
			}
		}
		expect(failures, failures.join('\n')).toEqual([])
	})

	for (const vp of WIDTHS.filter(({ name }) => name === 'mobile-390' || name === 'desktop')) {
		test(`controls are not covered at ${vp.name} (${vp.width}px)`, async ({ page, member }) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			const isPhone = vp.width < 768
			const agentId = await createAgent(page, 'Assistant', 'Controls check')
			const trigger = page.locator('[data-sidebar="trigger"]')
			const header = page.locator('main > div > header, main > header')
			const headerControls = header.locator('button, a, h1, [data-slot="badge"]')

			await page.goto(`/chat/${agentId}`)
			const configure = header.getByRole('button', { name: 'Configure' })
			await expectReachable('chat', {
				'sidebar trigger': trigger,
				call: header.getByRole('button', { name: 'Call' }),
				configure,
				composer: page.getByRole('textbox', { name: 'Message' }),
			})
			await expectApart('chat header', headerControls)

			await configure.click()
			const sheet = page.getByRole('dialog', { name: /^Configure/ })
			const close = sheet.getByRole('button', { name: 'Close' })
			const allSettings = sheet.getByRole('link', { name: 'All settings' }).first()
			await expectReachable('configure sheet', { close, 'all settings': allSettings })
			await expectApart('configure sheet header', allSettings.or(close))
			await close.click()
			await expect(sheet).toBeHidden()

			await openSidebar(page, isPhone)
			const sidebar = isPhone
				? page.getByRole('dialog', { name: 'Sidebar' })
				: page.locator('[data-slot="sidebar-container"]')
			const link = (name: string) => sidebar.getByRole('link', { name, exact: true })
			await expectReachable('sidebar', {
				'org switcher': sidebar.getByRole('button', { name: /Organization$/ }),
				home: link('Home'),
				agents: link('Agents'),
				members: link('Members'),
				usage: link('Usage'),
				'connected apps': link('Connected apps'),
				'user menu': sidebar.getByRole('button', { name: member.user.email }),
			})
			await expectApart('sidebar', sidebar.locator('button, a'))

			await page.goto(`/settings/${agentId}`)
			await expectReachable('settings', {
				'sidebar trigger': trigger,
				chat: header.getByRole('link', { name: 'Chat' }),
				...(isPhone
					? { 'more actions': header.getByRole('button', { name: 'More actions' }) }
					: { import: header.getByRole('button', { name: 'Import agent' }) }),
			})
			await expectApart('settings header', headerControls)

			const tabs = page.getByRole('tab')
			await expect(tabs).toHaveCount(4)
			for (const [i, tab] of (await tabs.all()).entries()) {
				await expectReachable('settings tabs', { [`tab ${i + 1}`]: tab })
			}
			await expectApart('settings tabs', tabs)
		})
	}
})

// Keyboard focus navigation: Tab must reach interactive controls in a sane order, the focused
// control must show a visible focus indicator, and focus must survive navigation (not be
// trapped on one element or lost to <body> with nothing reachable afterwards).
type FocusStop = { name: string; role: string; visible: boolean }

async function describeFocus(page: Page): Promise<FocusStop | null> {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null
		if (!el || el === document.body) return null
		// Only interactive controls count: focusable chart wrappers etc. are not controls.
		const interactive =
			el.matches('a[href], button, input, select, textarea') ||
			['switch', 'combobox', 'tab', 'menuitem', 'link', 'button'].includes(
				el.getAttribute('role') ?? '',
			)
		if (!interactive) return null
		const style = getComputedStyle(el)
		const name =
			el.getAttribute('aria-label')?.trim() ||
			el.textContent?.trim().slice(0, 40) ||
			el.tagName.toLowerCase()
		return {
			name,
			role: el.getAttribute('role') ?? el.tagName.toLowerCase(),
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

test.describe('keyboard focus navigation', () => {
	test.skip(({ isMobile }) => isMobile, 'sets its own viewports; runs once, on the desktop project')

	for (const vp of WIDTHS.filter(
		(w) => w.name === 'phone' || w.name === 'mobile-390' || w.name === 'desktop',
	)) {
		test(`Tab reaches visible, ordered controls at ${vp.name} (${vp.width}px)`, async ({
			page,
			member: _,
		}, testInfo) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			await page.goto('/')
			await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
			const stops = await tabStops(page, 12)
			const shot = await page.screenshot({ fullPage: false })
			await testInfo.attach(`focus-${vp.name}`, { body: shot, contentType: 'image/png' })
			const names = stops.map((s) => s.name)
			expect(
				stops.length,
				'Tab should reach at least 4 interactive controls',
			).toBeGreaterThanOrEqual(4)
			expect(
				new Set(names).size,
				`Tab should not be trapped on one control: ${names.join(' -> ')}`,
			).toBeGreaterThanOrEqual(3)
			for (let i = 1; i < names.length; i++) {
				expect(names[i], `consecutive Tab stops must differ (${names.join(' -> ')})`).not.toBe(
					names[i - 1],
				)
			}
			expect(
				stops.every((s) => s.visible),
				`every focused control must show a focus indicator: ${stops.map((s) => `${s.name}(${s.visible ? 'visible' : 'no indicator'})`).join(' -> ')}`,
			).toBe(true)
			expect(
				names.some((n) => /Toggle Sidebar|Home|Agents|Members/.test(n)),
				`Tab should reach a shell control (Toggle Sidebar / Home / Agents / Members): ${names.join(' -> ')}`,
			).toBe(true)
			// On phones the sidebar is closed, so its links are not in the Tab order yet: open it
			// from the keyboard and confirm the nav links then appear in a sane order.
			if (!names.some((n) => ['Home', 'Agents', 'Members'].includes(n))) {
				await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
				let opened = false
				for (let i = 0; i < 8 && !opened; i++) {
					await page.keyboard.press('Tab')
					const stop = await describeFocus(page)
					if (stop?.name === 'Toggle Sidebar') {
						await page.keyboard.press('Enter')
						await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible()
						opened = true
					}
				}
				expect(
					opened,
					'Tab should reach Toggle Sidebar so the sidebar can be opened by keyboard',
				).toBe(true)
				const navStops = await tabStops(page, 12)
				const navNames = navStops.map((s) => s.name)
				const order = ['Home', 'Agents', 'Members'].map((n) => navNames.indexOf(n))
				expect(
					order.every((i) => i >= 0),
					`opened sidebar should expose Home/Agents/Members: ${navNames.join(' -> ')}`,
				).toBe(true)
				expect(order[0]).toBeLessThan(order[1])
				expect(order[1]).toBeLessThan(order[2])
				expect(
					navStops.every((s) => s.visible),
					'opened sidebar controls must show a focus indicator',
				).toBe(true)
			}
		})

		test(`focus survives keyboard navigation to Agents at ${vp.name} (${vp.width}px)`, async ({
			page,
			member: _,
		}, testInfo) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			await page.goto('/')
			await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
			// Walk Tab until the Agents link is focused, opening the sidebar first if needed.
			let reachedAgents = false
			for (let i = 0; i < 25 && !reachedAgents; i++) {
				await page.keyboard.press('Tab')
				const stop = await describeFocus(page)
				if (!stop) continue
				if (stop.name === 'Agents') {
					reachedAgents = true
				} else if (stop.name === 'Toggle Sidebar') {
					await page.keyboard.press('Enter')
					await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible()
				}
			}
			expect(
				reachedAgents,
				'Tab should reach the Agents link (opening the sidebar first if needed)',
			).toBe(true)
			await page.keyboard.press('Enter')
			await expect(page).toHaveURL(/\/agents$/)
			await expect(page.getByRole('heading', { name: 'Agents' })).toBeVisible()
			const shot = await page.screenshot({ fullPage: false })
			await testInfo.attach(`focus-after-nav-${vp.name}`, { body: shot, contentType: 'image/png' })
			// Focus is not lost: Tab from the new page reaches distinct, visible controls again.
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
			const after = await tabStops(page, 6)
			expect(
				after.length,
				'Tab should still reach controls after navigation',
			).toBeGreaterThanOrEqual(2)
			expect(new Set(after.map((s) => s.name)).size).toBeGreaterThanOrEqual(2)
			expect(
				after.every((s) => s.visible),
				'focus indicator must be visible after navigation',
			).toBe(true)
		})
	}
})
