import { describe, expect, it } from 'vitest'
import manifestText from '../public/manifest.webmanifest?raw'
import swSource from '../public/sw.js?raw'
import { registerPwa } from '../src/lib/pwa'

const manifest = JSON.parse(manifestText) as Record<string, unknown>

describe('PWA manifest', () => {
	it('declares an installable standalone app', () => {
		expect(manifest.name).toBe('Hare')
		expect(manifest.short_name).toBe('Hare')
		expect(manifest.display).toBe('standalone')
		expect(manifest.start_url).toBe('/')
		expect(manifest.scope).toBe('/')
		expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i)
		expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i)
	})

	it('ships any-purpose and maskable icons at installable sizes', () => {
		const icons = manifest.icons as Array<{
			src: string
			sizes: string
			type: string
			purpose: string
		}>
		expect(icons.length).toBeGreaterThanOrEqual(3)
		expect(icons.some((icon) => icon.sizes === '192x192' && icon.purpose === 'any')).toBe(true)
		expect(icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any')).toBe(true)
		expect(icons.some((icon) => icon.purpose === 'maskable' && icon.sizes === '512x512')).toBe(true)
		expect(icons.every((icon) => icon.type === 'image/png' && icon.src.startsWith('/'))).toBe(true)
	})
})

describe('service worker', () => {
	it('precaches only the offline shell and never caches API, MCP, or auth traffic', () => {
		expect(swSource).toContain("'/offline.html'")
		expect(swSource).toContain("request.mode === 'navigate'")
		expect(swSource).toContain("url.pathname.startsWith('/api/')")
		expect(swSource).toContain("url.pathname === '/mcp'")
		expect(swSource).toContain("url.pathname.startsWith('/mcp/')")
		expect(swSource).toContain("url.pathname.startsWith('/agents/')")
		expect(swSource).toContain("url.pathname.startsWith('/invite/')")
		expect(swSource).toContain("url.pathname.startsWith('/sign-in')")
		// Non-navigation requests fall through to the network, so hashed chunks
		// are never served stale by the worker.
		expect(swSource).not.toContain('caches.match(request)')
	})

	it('handles pushes too, since it replaces any other worker at the same scope', async () => {
		const g = globalThis as Record<string, unknown>
		const { addEventListener, importScripts } = g
		const imported: string[] = []
		try {
			g.addEventListener = () => undefined
			g.importScripts = (...urls: string[]) => imported.push(...urls)
			await import('../public/sw.js')
		} finally {
			g.addEventListener = addEventListener
			g.importScripts = importScripts
		}
		expect(imported).toEqual(['/push-sw.js'])
	})

	it('is a safe no-op during SSR when window is unavailable', () => {
		expect(() => registerPwa()).not.toThrow()
	})
})
