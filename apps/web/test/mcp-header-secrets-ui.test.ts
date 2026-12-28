import { AgentDefinitionV1, parseDefinition } from '@hare/definition'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AddMcpServer, McpTransportSelectView } from '../src/components/agent-settings/mcp-section'
import { newMcpServer } from '../src/lib/mcp-section'
import {
	McpHeaderSecretControl,
	McpHeaderSecretControlView,
} from '../src/components/mcp-header-secrets'
import {
	afterMcpSecretSaved,
	headerSecretProblems,
	initialMcpHeaderSecretForm,
	MCP_HEADER_NAME_MAX,
	MCP_HEADER_SECRET_HINT,
	MCP_HEADER_SECRET_TITLE,
	type McpHeaderSecretStatus,
	mcpHeaderSecretQuery,
	redactHeaderSecret,
} from '../src/lib/mcp-header-secrets'

const unconfigured = { configured: false, headerName: null, updatedAt: null }
const configured = {
	configured: true,
	headerName: 'Authorization',
	updatedAt: '2026-12-23T12:00:00.000Z',
}

const renderControl = (props: Partial<Parameters<typeof McpHeaderSecretControlView>[0]> = {}) =>
	renderToStaticMarkup(
		createElement(McpHeaderSecretControlView, {
			serverName: 'github',
			status: unconfigured,
			headerName: '',
			secret: '',
			...props,
		}),
	)

describe('MCP header secret form helpers', () => {
	it('validates HTTP header names and non-empty single-line secrets', () => {
		expect(headerSecretProblems({ headerName: '', secret: '' })).toEqual({
			headerName: 'Enter a header name.',
			secret: 'Enter the secret value.',
		})
		expect(headerSecretProblems({ headerName: 'Bad Header', secret: 'x' }).headerName).toMatch(
			/HTTP header name characters/,
		)
		expect(headerSecretProblems({ headerName: 'Authorization:', secret: 'x' }).headerName).toMatch(
			/HTTP header name characters/,
		)
		expect(
			headerSecretProblems({ headerName: 'a'.repeat(MCP_HEADER_NAME_MAX + 1), secret: 'x' })
				.headerName,
		).toMatch(/256 characters or fewer/)
		expect(headerSecretProblems({ headerName: 'Authorization', secret: 'a\nb' }).secret).toBe(
			'The secret must be a single line.',
		)
		expect(headerSecretProblems({ headerName: 'Authorization', secret: 'a\rb' }).secret).toBe(
			'The secret must be a single line.',
		)
		for (const headerName of ['Authorization', 'X-Api-Key', 'x_custom', 'X-GitHub-Token']) {
			expect(headerSecretProblems({ headerName, secret: 'Bearer value' })).toEqual({
				headerName: null,
				secret: null,
			})
		}
		// The header name is trimmed like the server input zod coercion; the secret is kept verbatim.
		expect(headerSecretProblems({ headerName: '  X-Api-Key  ', secret: ' spaced ' })).toEqual({
			headerName: null,
			secret: null,
		})
	})

	it('starts from the configured header name and always leaves the secret blank', () => {
		expect(initialMcpHeaderSecretForm(unconfigured)).toEqual({ headerName: '', secret: '' })
		expect(initialMcpHeaderSecretForm(configured)).toEqual({
			headerName: 'Authorization',
			secret: '',
		})
		expect(initialMcpHeaderSecretForm(null)).toEqual({ headerName: '', secret: '' })
	})

	it('clears the entered secret after a save response', () => {
		expect(afterMcpSecretSaved(configured)).toEqual({ headerName: 'Authorization', secret: '' })
		expect(afterMcpSecretSaved(unconfigured)).toEqual({ headerName: '', secret: '' })
	})

	it('redacts a submitted secret from any error text before display', () => {
		expect(redactHeaderSecret('upstream rejected super-secret value', 'super-secret')).toBe(
			'upstream rejected [redacted] value',
		)
		expect(redactHeaderSecret('super-secret and super-secret', 'super-secret')).toBe(
			'[redacted] and [redacted]',
		)
		expect(redactHeaderSecret('plain failure', '')).toBe('plain failure')
	})
})

describe('MCP header secret control markup', () => {
	it('shows the title, hint, and unconfigured status with Set secret and no Clear', () => {
		const html = renderControl()
		expect(html).toContain(MCP_HEADER_SECRET_TITLE)
		expect(html).toContain(MCP_HEADER_SECRET_HINT)
		expect(html).toContain('data-mcp-header-secret-for="github"')
		expect(html).toContain('>Not configured<')
		expect(html).not.toContain('>Configured<')
		expect(html).toContain('Header name')
		expect(html).toContain('Header secret')
		expect(html).toContain('type="password"')
		expect(html).toContain('name="mcp-header-secret-value-github"')
		expect(html).toMatch(/autocomplete="new-password"/i)
		expect(html).toContain('Set secret')
		expect(html).not.toContain('Update secret')
		expect(html).not.toContain('Clear secret')
		// No stored secret metadata is rendered when unconfigured.
		expect(html).not.toContain('data-mcp-header-secret-header-name')
	})

	it('shows configured status and headerName with Update and Clear actions', () => {
		const html = renderControl({ status: configured, headerName: 'Authorization' })
		expect(html).toContain('>Configured<')
		expect(html).toContain('data-mcp-header-secret-header-name')
		expect(html).toContain('>Authorization<')
		expect(html).toContain('Update secret')
		expect(html).toContain('Clear secret')
		expect(html).not.toContain('Set secret')
		expect(html).toContain('type="password"')
	})

	it('masks the secret and renders no saved secret value', () => {
		const html = renderControl({ status: configured, headerName: 'Authorization' })
		// The only secret input is a password input, and its controlled value is empty.
		const passwordInput = html.match(/<input[^>]*type="password"[^>]*>/)?.[0] ?? ''
		expect(passwordInput).toContain('type="password"')
		expect(passwordInput).toMatch(/value=""/)
		expect(html).not.toContain('saved-secret-token')
		// The view has no secret prop at all; status carries only metadata.
		expect(Object.keys(configured).sort()).toEqual(['configured', 'headerName', 'updatedAt'])
	})

	it('clears the secret input when rendered from the post-save form state', () => {
		const form = afterMcpSecretSaved(configured)
		expect(form.secret).toBe('')
		const html = renderControl({ status: configured, ...form })
		const passwordInput = html.match(/<input[^>]*type="password"[^>]*>/)?.[0] ?? ''
		expect(passwordInput).toMatch(/value=""/)
	})

	it('shows field errors only after submit validation is requested', () => {
		const hidden = renderControl({ headerName: 'Bad Header', secret: '' })
		expect(hidden).not.toContain('HTTP header name characters')
		expect(hidden).not.toContain('Enter the secret value.')
		expect(hidden).toContain('aria-invalid="false"')

		const shown = renderControl({ headerName: 'Bad Header', secret: '', showProblems: true })
		expect(shown).toContain('HTTP header name characters')
		expect(shown).toContain('Enter the secret value.')
		expect(shown).toContain('aria-invalid="true"')
	})

	it('disables inputs and actions when not editable, and disables actions while saving', () => {
		const readOnly = renderControl({
			status: configured,
			headerName: 'Authorization',
			editable: false,
		})
		expect(readOnly).toMatch(/<input[^>]*id="[^"]*-header-name"[^>]*disabled=""/)
		expect(readOnly).toMatch(/<input[^>]*type="password"[^>]*disabled=""/)
		expect(readOnly).toMatch(/<button[^>]*disabled=""[^>]*>.*Update secret/)
		expect(readOnly).toMatch(/<button[^>]*disabled=""[^>]*>.*Clear secret/)

		const saving = renderControl({ status: configured, headerName: 'Authorization', saving: true })
		expect(saving).toMatch(/<button[^>]*disabled=""[^>]*>.*Update secret/)
	})

	it('shows loading and load-error states without a form', () => {
		const loading = renderControl({ status: null, loading: true })
		expect(loading).toContain('Loading static HTTP header secret')
		expect(loading).not.toContain('type="password"')

		const failed = renderControl({
			status: null,
			failed: {
				error: new Error('Could not reach the API.'),
				isFetching: false,
				refetch: () => undefined,
			},
		})
		expect(failed).toContain('Could not load static HTTP header secret')
		expect(failed).toContain('Try again')
		expect(failed).toContain('Could not reach the API.')
		expect(failed).not.toContain('type="password"')
	})

	it('renders success and error feedback with the right role', () => {
		const success = renderControl({
			status: configured,
			headerName: 'Authorization',
			feedback: { kind: 'success', message: 'Saved static HTTP header secret for github.' },
		})
		expect(success).toContain('role="status"')
		expect(success).toContain('Saved static HTTP header secret for github.')

		const failure = renderControl({
			status: unconfigured,
			feedback: {
				kind: 'error',
				message: redactHeaderSecret('Rejected [redacted] at upstream', 'top-secret'),
			},
		})
		expect(failure).toContain('role="alert"')
		expect(failure).toContain('Rejected [redacted] at upstream')
		expect(failure).not.toContain('top-secret')
	})
})

describe('MCP header secret control query wiring', () => {
	const renderWithCache = (seed?: McpHeaderSecretStatus) => {
		const client = new QueryClient({
			defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
		})
		if (seed) {
			client.setQueryData(mcpHeaderSecretQuery('org-1', 'agent-1', 'github').queryKey, seed)
		}
		return renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client },
				createElement(McpHeaderSecretControl, {
					orgId: 'org-1',
					agentId: 'agent-1',
					serverName: 'github',
				}),
			),
		)
	}

	it('renders the configured status and headerName from the server-secret query', () => {
		const html = renderWithCache(configured)
		expect(html).toContain('data-mcp-header-secret-for="github"')
		expect(html).toContain('>Configured<')
		expect(html).toContain('>Authorization<')
		expect(html).toContain('Update secret')
		expect(html).toContain('Clear secret')
		expect(html).toContain('type="password"')
	})

	it('renders the unconfigured form from the query cache', () => {
		const html = renderWithCache(unconfigured)
		expect(html).toContain('>Not configured<')
		expect(html).toContain('Set secret')
		expect(html).not.toContain('Clear secret')
	})
})

describe('MCP header secret stays out of AgentDefinitionV1', () => {
	it('rejects a server definition carrying a secret field', () => {
		const withSecret = {
			name: 'A',
			model: { id: '@cf/google/gemma-4-26b-a4b-it' },
			instructions: 'Be helpful.',
			mcp: {
				servers: [
					{
						name: 'github',
						url: 'https://mcp.example.com/mcp',
						headerName: 'Authorization',
						secret: 'super-secret',
					},
				],
			},
		}
		expect(AgentDefinitionV1.safeParse(withSecret).success).toBe(false)

		const clean = parseDefinition({
			name: 'A',
			model: { id: '@cf/google/gemma-4-26b-a4b-it' },
			instructions: 'Be helpful.',
			mcp: { servers: [{ name: 'github', url: 'https://mcp.example.com/mcp' }] },
		})
		expect(AgentDefinitionV1.safeParse(clean).success).toBe(true)
		expect(JSON.stringify(clean)).not.toContain('super-secret')
		expect(JSON.stringify(clean)).not.toContain('headerName')
	})

	it('builds new MCP servers with only definition fields', () => {
		const server = newMcpServer({
			name: 'github',
			url: 'https://mcp.example.com/mcp',
			transport: 'streamable-http',
		})
		expect(Object.keys(server).sort()).toEqual([
			'approval',
			'elicitation',
			'name',
			'transport',
			'url',
		])
		expect(JSON.stringify(server)).not.toContain('secret')
	})

	it('renders the existing add-server control and transport picker without secret inputs', () => {
		const html = renderToStaticMarkup(
			createElement(AddMcpServer, { taken: [], disabled: false, onAdd: () => {} }),
		)
		expect(html).toContain('Add server')
		expect(html).not.toContain('type="password"')
		const select = renderToStaticMarkup(
			createElement(McpTransportSelectView, { value: 'auto', onChange: () => {} }),
		)
		expect(select).toContain('Auto')
	})
})
