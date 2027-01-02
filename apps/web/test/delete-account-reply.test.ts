import { describe, expect, it } from 'vitest'
import { deleteAccount } from '../src/lib/account'

const UNCONFIRMED =
	"We couldn't confirm that your account was deleted. Sign in to check. If it's gone, signing in creates a new account."

const answering = (response: () => Promise<Response>) => response as unknown as typeof fetch

describe('deleting an account when the answer does not arrive', () => {
	it('does not claim anything when the request gets no reply', async () => {
		const lost = answering(() => Promise.reject(new TypeError('Failed to fetch')))

		await expect(deleteAccount(lost)).rejects.toThrow(UNCONFIRMED)
	})

	it('does not claim anything when something in between answers with a bare server error', async () => {
		const gateway = answering(async () => new Response('Bad gateway', { status: 502 }))

		await expect(deleteAccount(gateway)).rejects.toThrow(UNCONFIRMED)
	})

	it("keeps the server's own words when it refuses", async () => {
		const refused = answering(async () =>
			Response.json({ message: 'Transfer your organization first.' }, { status: 409 }),
		)

		await expect(deleteAccount(refused)).rejects.toThrow('Transfer your organization first.')
	})
})
