import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { McpHeaderSecretControlView } from '../src/components/mcp-header-secrets'
import {
	authorizationSchemeHint,
	formatSecretUpdatedDate,
	MCP_HEADER_NAME_PRESETS,
} from '../src/lib/mcp-secret-ux'

describe('mcp-secret-ux pure helpers', () => {
	it('offers Authorization scheme hints only when missing a scheme and never echoes the secret', () => {
		const rawToken = 'ghp_super_secret_token_value'
		const hint = authorizationSchemeHint('Authorization', rawToken)
		expect(hint).toContain('Bearer')
		expect(hint).not.toContain(rawToken)
		expect(authorizationSchemeHint('authorization', `Bearer ${rawToken}`)).toBeNull()
		expect(authorizationSchemeHint('Authorization', 'Basic dXNlcjpwYXNz')).toBeNull()
		expect(authorizationSchemeHint('X-Api-Key', rawToken)).toBeNull()
		expect(authorizationSchemeHint('Authorization', '   ')).toBeNull()
	})

	it('formats deterministic UTC update dates safely', () => {
		expect(formatSecretUpdatedDate('2026-12-23T12:00:00.000Z')).toBe('2026-12-23')
		expect(formatSecretUpdatedDate('not-a-date')).toBeNull()
		expect(formatSecretUpdatedDate(null)).toBeNull()
	})
})

describe('McpHeaderSecretControlView UX markup', () => {
	it('renders header presets, visibility toggle, safe Authorization hint, and updated metadata', () => {
		const html = renderToStaticMarkup(
			createElement(McpHeaderSecretControlView, {
				serverName: 'github',
				status: {
					configured: true,
					headerName: 'Authorization',
					updatedAt: '2026-12-23T12:00:00.000Z',
				},
				headerName: 'Authorization',
				secret: 'raw-secret-without-bearer',
			}),
		)
		for (const preset of MCP_HEADER_NAME_PRESETS) {
			expect(html).toContain(preset.name)
		}
		expect(html).toContain('aria-label="Show secret"')
		expect(html).toContain('type="password"')
		expect(html).toContain('data-mcp-header-auth-hint')
		expect(html).toContain('aria-label="Copy Authorization"')
		expect(html).toContain('Updated 2026-12-23')
		// Keep aria-labels disjoint from the input labels ("Header name" / "Header secret") so
		// getByLabel('Header name') and getByLabel('Header secret') stay unambiguous.
		const ariaLabels = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) =>
			(m[1] ?? '').toLowerCase(),
		)
		expect(ariaLabels.some((label) => label.includes('header name'))).toBe(false)
		expect(ariaLabels.some((label) => label.includes('header secret'))).toBe(false)
	})
})
