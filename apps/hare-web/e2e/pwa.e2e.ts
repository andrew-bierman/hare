import { expect, test } from './fixtures'

test('PWA assets are served and installable', async ({ page }) => {
	const manifest = await page.request.get('/manifest.webmanifest')
	expect(manifest.ok()).toBe(true)
	expect(manifest.headers()['content-type']).toContain('application/manifest+json')
	const body = (await manifest.json()) as {
		name: string
		short_name: string
		display: string
		start_url: string
		icons: Array<{ src: string; sizes: string; purpose: string }>
	}
	expect(body.name).toBe('Hare')
	expect(body.short_name).toBe('Hare')
	expect(body.display).toBe('standalone')
	expect(body.start_url).toBe('/')
	expect(body.icons.length).toBeGreaterThan(0)
	expect(body.icons.every((icon) => icon.src.startsWith('/icons/'))).toBe(true)
	expect(body.icons.some((icon) => icon.purpose === 'maskable')).toBe(true)

	const sw = await page.request.get('/sw.js')
	expect(sw.ok()).toBe(true)
	expect(await sw.text()).toContain('/offline.html')

	const offline = await page.request.get('/offline.html')
	expect(offline.ok()).toBe(true)

	expect(await offline.text()).toContain("You're offline")

	// Every declared icon must actually be served as a PNG (installability
	// depends on the browser being able to fetch the maskable icon).
	for (const icon of body.icons) {
		const response = await page.request.get(icon.src)
		expect(response.ok(), `icon ${icon.src}`).toBe(true)
		expect(response.headers()['content-type']).toContain('image/png')
		expect((await response.body()).length).toBeGreaterThan(1024)
	}

	// Verify SSR/hydration renders PWA links and meta cleanly (console guard active).
	await page.goto('/sign-in')
	await expect(page.getByText('Sign in to Hare', { exact: true })).toBeVisible()
	await expect(page.locator('link[rel="manifest"]')).toHaveCount(1)
	await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
		'href',
		'/manifest.webmanifest',
	)
	await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1)
	await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
		'href',
		'/icons/apple-touch-icon.png',
	)
})
