import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { APIRequestContext, Page } from '@playwright/test'
import { test as base, BASE_URL, expect } from './fixtures'
import { adminMember } from './seed'

/** An MCP client on this machine: a page that receives the redirect, and what it was sent. */
interface LocalClient {
	redirectUri: string
	/** The query of the redirect, once the browser has followed it. */
	redirected: Promise<URLSearchParams>
}

const test = base.extend<{ client: LocalClient }>({
	client: async ({}, use) => {
		let onRedirect: (query: URLSearchParams) => void
		const redirected = new Promise<URLSearchParams>((resolve) => {
			onRedirect = resolve
		})
		const server = createServer((req, res) => {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1')
			if (url.pathname !== '/callback') return res.writeHead(404).end()
			onRedirect(url.searchParams)
			res
				.writeHead(200, { 'content-type': 'text/html' })
				.end('<title>Client</title>You can go back.')
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const { port } = server.address() as AddressInfo
		await use({ redirectUri: `http://127.0.0.1:${port}/callback`, redirected })
		server.closeAllConnections()
		await new Promise((resolve) => server.close(resolve))
	},
})

/** Registers a public client the way an MCP client does: with no session. */
async function register(options: {
	request: APIRequestContext
	name: string
	redirectUri: string
	scope: string
}) {
	const { request, name, redirectUri, scope } = options
	const res = await request.post('/api/auth/oauth2/register', {
		data: {
			client_name: name,
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			scope,
		},
	})
	expect(res.status()).toBe(201)
	return ((await res.json()) as { client_id: string }).client_id
}

/** The client's sign-in link, and the verifier its code will need. */
function signInLink(options: { clientId: string; redirectUri: string; scope: string }) {
	const { clientId, redirectUri, scope } = options
	const verifier = randomBytes(32).toString('base64url')
	const query = new URLSearchParams({
		client_id: clientId,
		response_type: 'code',
		redirect_uri: redirectUri,
		scope,
		state: 'e2e-state',
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
	})
	return { url: `/api/auth/oauth2/authorize?${query}`, verifier }
}

/** Follows the link in the member's browser, which must land on the consent page. */
async function openConsent(page: Page, url: string) {
	await page.goto(url)
	await expect(page).toHaveURL(({ pathname }) => pathname === '/oauth/consent')
}

/** Answers the consent page and waits until the browser is back at the client. */
async function answer(options: { page: Page; client: LocalClient; button: 'Allow' | 'Deny' }) {
	const { page, client, button } = options
	await page.getByRole('button', { name: button, exact: true }).click()
	const query = await client.redirected
	await expect(page.getByText('You can go back.')).toBeVisible()
	return query
}

async function readMe(request: APIRequestContext, token: string) {
	return request.post('/mcp', {
		headers: {
			authorization: `Bearer ${token}`,
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': '2025-11-25',
		},
		data: {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'getMe', arguments: {} },
		},
	})
}

test('an allowed app reads with its token until it is revoked', async ({
	page,
	request,
	member,
	client,
}) => {
	const name = 'Trail Notes'
	const scope = 'hare:read'
	const { redirectUri } = client
	const clientId = await register({ request, name, redirectUri, scope })
	const { url, verifier } = signInLink({ clientId, redirectUri, scope })
	await openConsent(page, url)
	await expect(page.getByText(`Authorize ${name}`)).toBeVisible()
	const query = await answer({ page, client, button: 'Allow' })
	expect(query.get('state')).toBe('e2e-state')
	const tokens = await request.post('/api/auth/oauth2/token', {
		form: {
			client_id: clientId,
			grant_type: 'authorization_code',
			code: query.get('code') ?? '',
			redirect_uri: redirectUri,
			code_verifier: verifier,
			resource: `${BASE_URL}/mcp`,
		},
	})
	expect(tokens.status()).toBe(200)
	const { access_token: token } = (await tokens.json()) as { access_token: string }
	const read = await readMe(request, token)
	expect(read.status()).toBe(200)
	expect(await read.text()).toContain(member.orgId)

	await page.goto('/connected-apps')
	await expect(page.getByText(name, { exact: true })).toBeVisible()
	await page.getByRole('button', { name: 'Revoke' }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()
	await expect(page.getByText('No connected apps')).toBeVisible()
	expect((await readMe(request, token)).status()).toBe(401)
})

test('a denied app gets an error and no code', async ({ page, request, member: _, client }) => {
	const scope = 'hare:read'
	const { redirectUri } = client
	const clientId = await register({ request, name: 'Not today', redirectUri, scope })
	await openConsent(page, signInLink({ clientId, redirectUri, scope }).url)
	const query = await answer({ page, client, button: 'Deny' })
	expect(query.get('error')).toBe('access_denied')
	expect(query.get('code')).toBeNull()
	await page.goto('/connected-apps')
	await expect(page.getByText('No connected apps')).toBeVisible()
})

test.describe('admin access', () => {
	// The browser logs the refusal, a 403 on a page load, as an error.
	test.use({ allowConsoleErrors: true })

	test('only a platform admin is asked to allow it', async ({ page, request, member, client }) => {
		const scope = 'hare:read hare:admin'
		const { redirectUri } = client
		const clientId = await register({ request, name: 'Wants it all', redirectUri, scope })
		const { url } = signInLink({ clientId, redirectUri, scope })

		const refused = await page.goto(url)
		expect(refused?.status()).toBe(403)
		await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
		expect(new URL(page.url()).origin).toBe(BASE_URL)

		// The same link does ask an admin, so it is the member's role that was refused.
		const { cookie } = await adminMember()
		expect(cookie.name).toBe(member.cookie.name)
		await page.context().addCookies([cookie])
		await openConsent(page, url)
		await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeEnabled()
	})
})
