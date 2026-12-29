import { describe, expect, it } from 'vitest'
import { isMcpExcludedOperation } from '../../../packages/core/src/oauth-clients'
import { listLinkedAccountsOp, unlinkAccountOp } from '../../../packages/core/src/linked-accounts'

describe('linked-accounts operations', () => {
	it('excludes unlinkAccount from MCP', () => {
		expect(isMcpExcludedOperation(unlinkAccountOp)).toBe(true)
	})

	it('defines GET /me/linked-accounts and DELETE /me/linked-accounts/:accountId', () => {
		expect(listLinkedAccountsOp.http).toEqual({ method: 'GET', path: '/me/linked-accounts' })
		expect(unlinkAccountOp.http).toEqual({
			method: 'DELETE',
			path: '/me/linked-accounts/:accountId',
		})
	})
})
