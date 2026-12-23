import { mkdirSync, writeFileSync } from 'node:fs'
import type { Page, TestInfo } from '@playwright/test'
import { createAgent, expect, test } from './fixtures'

// Every signed-in screen must fit its viewport: no sideways scroll and no element sticking out. Also
// saves a screenshot per screen and width (attached to the report) so layouts can be looked at.
const WIDTHS = [
	{ name: 'phone', width: 375, height: 740 },
	{ name: 'tablet', width: 820, height: 1100 },
	{ name: 'desktop', width: 1280, height: 800 },
]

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
					failures.push((error as Error).message.split('\n')[0] ?? name)
				}
			}
			// The configure sheet over a chat.
			await page.goto(`/chat/${agentId}`)
			const configure = page.getByRole('button', { name: 'Configure' })
			if (await configure.isVisible()) {
				await configure.click()
				const sheet = page.getByRole('dialog')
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
					failures.push((error as Error).message.split('\n')[0] ?? 'configure sheet')
				}
			}
			expect(failures, failures.join('\n')).toEqual([])
		})
	}
})
