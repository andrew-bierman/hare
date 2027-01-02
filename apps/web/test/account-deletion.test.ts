import { ACCOUNT_CLOSING_MESSAGE } from '@hare/kit/browser'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DeleteAccountConfirmation } from '../src/components/nav-user'
import {
	DELETE_ACCOUNT_FALLBACK_ERROR,
	deleteAccount,
	deleteAccountErrorMessage,
} from '../src/lib/account'

// Radix Dialog requires its Root context for Title/Description, which SSR markup tests do not mount.
vi.mock('@/components/ui/dialog', async () => {
	const { createElement } = await import('react')
	const box =
		(tag: string) =>
		({ children }: { children?: ReactNode }) =>
			createElement(tag, null, children)
	return {
		Dialog: box('div'),
		DialogContent: box('div'),
		DialogDescription: box('p'),
		DialogFooter: box('div'),
		DialogHeader: box('div'),
		DialogTitle: box('h2'),
	}
})

const mockFetch = (response: Response) => vi.fn(() => Promise.resolve(response))

describe('deleteAccount client', () => {
	it('sends DELETE /api/v1/me and resolves on success', async () => {
		const fetchMock = mockFetch(new Response(JSON.stringify({ ok: true }), { status: 200 }))
		await deleteAccount(fetchMock as unknown as typeof fetch)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/v1/me',
			expect.objectContaining({ method: 'DELETE' }),
		)
	})

	it('says when the person has to remove Hare at Apple themselves', async () => {
		const answer = (body: unknown) =>
			deleteAccount(mockFetch(Response.json(body)) as unknown as typeof fetch)
		expect(await answer({ ok: true, appleAccessRemains: true })).toEqual({
			appleAccessRemains: true,
		})
		expect(await answer({ ok: true })).toEqual({ appleAccessRemains: false })
	})

	it('throws the server error message when deletion is rejected', async () => {
		const fetchMock = mockFetch(
			new Response(JSON.stringify({ error: 'UNAUTHORIZED', message: 'Sign in first.' }), {
				status: 401,
			}),
		)
		await expect(deleteAccount(fetchMock as unknown as typeof fetch)).rejects.toThrow(
			'Sign in first.',
		)
	})

	it('falls back to a status message when the error body is not JSON', async () => {
		const fetchMock = mockFetch(new Response('upstream failed', { status: 500 }))
		await expect(deleteAccount(fetchMock as unknown as typeof fetch)).rejects.toThrow(
			'Could not delete your account (HTTP 500).',
		)
	})

	it('normalizes unknown errors for display', () => {
		expect(deleteAccountErrorMessage(new Error('Org cleanup failed.'))).toBe('Org cleanup failed.')
		expect(deleteAccountErrorMessage(new Error('   '))).toBe(DELETE_ACCOUNT_FALLBACK_ERROR)
		expect(deleteAccountErrorMessage('nope')).toBe(DELETE_ACCOUNT_FALLBACK_ERROR)
	})
})

describe('DeleteAccountConfirmation markup', () => {
	const render = (props: Partial<Parameters<typeof DeleteAccountConfirmation>[0]> = {}) =>
		renderToStaticMarkup(createElement(DeleteAccountConfirmation, props))

	it('explains the irreversible consequence and offers cancel and delete actions', () => {
		const html = render()
		expect(html).toContain('Delete account')
		expect(html).toContain('permanently deletes your account')
		expect(html).toContain('cannot be undone')
		expect(html).toContain('We keep billing records')
		expect(html).toContain('Cancel')
		expect(html).toContain('Delete account')
		expect(html).not.toContain('role="alert"')
	})

	it('shows the error state without hiding the actions', () => {
		const html = render({ error: 'Could not delete your account (HTTP 500).' })
		expect(html).toContain('role="alert"')
		expect(html).toContain('Could not delete your account (HTTP 500).')
		expect(html).toContain('Cancel')
	})

	it('offers only signing out once the account is closing, and not as an error', () => {
		const html = render({ error: ACCOUNT_CLOSING_MESSAGE })
		expect(html).toContain('This account is being deleted')
		expect(html).toContain('Sign out')
		expect(html).not.toContain('role="alert"')
		expect(html).not.toContain('Cancel')
		expect(html).not.toContain('permanently deletes')
		expect(html.match(/<button/g)).toHaveLength(1)
	})

	it('disables the actions and shows progress while deleting', () => {
		const html = render({ pending: true })
		expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cancel/)
		expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Deleting…/)
	})
})
