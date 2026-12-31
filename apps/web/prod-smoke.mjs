import { chromium, devices } from '@playwright/test'
const b = await chromium.launch()
for (const [name, opts] of [['desktop', {}], ['phone', devices['Pixel 7']]]) {
	const p = await (await b.newContext(opts)).newPage()
	const errs = []
	p.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
	p.on('pageerror', (e) => errs.push(e.message))
	for (const path of ['/', '/sign-in', '/admin']) {
		const r = await p.goto('https://hare.biermancollective.com' + path, { waitUntil: 'networkidle' })
		console.log('PROD', name, path, r.status(), '->', new URL(p.url()).pathname, '|', (await p.locator('h1,h2,button').allInnerTexts()).slice(0, 4).join(' / '))
	}
	console.log('PROD', name, 'console errors:', errs.length, errs.slice(0, 3))
}
await b.close()
