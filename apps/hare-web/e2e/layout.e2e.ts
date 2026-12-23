import { mkdirSync, writeFileSync } from 'node:fs'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { createAgent, expect, openSidebar, test } from './fixtures'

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

	test('settings tabs do not overflow or overlap at 390px', async ({
		page,
		member: _,
	}, testInfo) => {
		await page.setViewportSize({ width: 390, height: 844 })
		const agentId = await createAgent(page, 'Assistant', 'Settings tabs check')
		await page.goto(`/settings/${agentId}`)
		const tabNames = [
			'Model',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
			'Sub-agents',
			'Schedules',
			'Memory',
			'Webhooks',
		]
		const failures: string[] = []
		for (const name of tabNames) {
			await page.getByRole('tab', { name, exact: true }).click()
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
			await expect(tabs).toHaveCount(9)
			await expectReachable(
				'settings tabs',
				Object.fromEntries((await tabs.all()).map((tab, i) => [`tab ${i + 1}`, tab])),
			)
			await expectApart('settings tabs', tabs)
		})
	}
})
