import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'

const deleteMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return {
		...actual,
		apiClient: async () => ({ v1: { me: { delete: deleteMock } } }),
	}
})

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

import {
	DELETE_ACCOUNT_FALLBACK_ERROR,
	DeleteAccountConfirmation,
	deleteAccount,
	deleteAccountErrorMessage,
} from '../src/components/nav-user'

describe('deleteAccount client', () => {
	it('sends DELETE /api/v1/me through the api client and resolves on success', async () => {
		deleteMock.mockResolvedValueOnce({ data: { ok: true }, error: null })
		await deleteAccount()
		expect(deleteMock).toHaveBeenCalledTimes(1)
		expect(deleteMock).toHaveBeenCalledWith()
	})

	it('surfaces the server error message when deletion is rejected', async () => {
		deleteMock.mockResolvedValueOnce({
			data: null,
			error: { status: 401, value: { error: 'UNAUTHORIZED', message: 'Sign in first.' } },
		})
		await expect(deleteAccount()).rejects.toThrow('Sign in first.')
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

	it('disables the actions and shows progress while deleting', () => {
		const html = render({ pending: true })
		expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cancel/)
		expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Deleting…/)
	})
})
