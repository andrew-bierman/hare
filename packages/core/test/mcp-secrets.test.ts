import * as data from '@hare/data'
import * as kit from '@hare/kit'
import { describe, expect, it, vi } from 'vitest'
import {
	clearMcpServerSecretOp,
	getMcpServerSecretStatusOp,
	SetMcpServerSecretBody,
	setMcpServerSecretOp,
} from '../src/mcp-secrets'
import type { Principal } from '../src/operation'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: async () => false,
	}
}

function makeAgentLookupDb(found: boolean) {
	return {
		select: () => ({
			from: () => ({
				where: () => ({
					limit: async () => (found ? [{ id: 'ag-1', organizationId: 'org-1' }] : []),
				}),
			}),
		}),
	} as unknown as data.Db
}

describe('SetMcpServerSecretBody', () => {
	it('validates HTTP header names and rejects newlines in secret values', () => {
		expect(
			SetMcpServerSecretBody.safeParse({ headerName: 'X-Api-Key', secret: 'tok_123' }).success,
		).toBe(true)
		expect(
			SetMcpServerSecretBody.safeParse({ headerName: 'Bad Header', secret: 'tok_123' }).success,
		).toBe(false)
		expect(
			SetMcpServerSecretBody.safeParse({ headerName: 'X:Colon', secret: 'tok_123' }).success,
		).toBe(false)
		expect(
			SetMcpServerSecretBody.safeParse({ headerName: 'Authorization', secret: 'Bearer\nabc' })
				.success,
		).toBe(false)
		expect(
			SetMcpServerSecretBody.safeParse({ headerName: 'Authorization', secret: 'Bearer\rabc' })
				.success,
		).toBe(false)
	})
})

describe('mcp-secrets operations', () => {
	it('getMcpServerSecretStatusOp enforces org/agent ownership and formats updatedAt', async () => {
		await expect(
			getMcpServerSecretStatusOp.run(
				{ db: makeAgentLookupDb(true), principal: makePrincipal() },
				{ agentId: 'ag-1', serverName: 'github' },
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN' })

		await expect(
			getMcpServerSecretStatusOp.run(
				{
					db: makeAgentLookupDb(false),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'member' },
				},
				{ agentId: 'ag-1', serverName: 'github' },
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })

		const updatedAt = new Date(1_700_000_000_000)
		const statusSpy = vi.spyOn(data, 'getMcpServerSecretStatus').mockResolvedValueOnce({
			configured: true,
			headerName: 'Authorization',
			updatedAt,
		})
		try {
			await expect(
				getMcpServerSecretStatusOp.run(
					{
						db: makeAgentLookupDb(true),
						principal: makePrincipal(),
						org: { id: 'org-1', role: 'member' },
					},
					{ agentId: 'ag-1', serverName: 'github' },
				),
			).resolves.toEqual({
				configured: true,
				headerName: 'Authorization',
				updatedAt: updatedAt.toISOString(),
			})
		} finally {
			statusSpy.mockRestore()
		}
	})

	it('setMcpServerSecretOp requires a KEK, encrypts with AAD, and stores metadata', async () => {
		await expect(
			setMcpServerSecretOp.run(
				{
					db: makeAgentLookupDb(true),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'owner' },
					mcpSecretKek: '   ',
				},
				{ agentId: 'ag-1', serverName: 'github', headerName: 'X-Token', secret: 'sec-1' },
			),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })

		const nowMs = 1_700_000_050_000
		const encryptSpy = vi
			.spyOn(kit, 'encryptMcpHeaderSecret')
			.mockResolvedValueOnce({ ciphertext: 'enc', iv: 'iv-1' })
		const setSpy = vi.spyOn(data, 'setMcpServerSecret').mockResolvedValueOnce({
			configured: true,
			headerName: 'X-Token',
			updatedAt: new Date(nowMs),
		})

		try {
			const result = await setMcpServerSecretOp.run(
				{
					db: makeAgentLookupDb(true),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'owner' },
					webhookKek: 'fallback-kek',
					now: () => nowMs,
				},
				{ agentId: 'ag-1', serverName: 'github', headerName: 'X-Token', secret: 'sec-1' },
			)
			expect(encryptSpy).toHaveBeenCalledWith({
				kek: 'fallback-kek',
				plaintext: 'sec-1',
				aad: kit.mcpHeaderSecretAad({
					organizationId: 'org-1',
					agentId: 'ag-1',
					serverName: 'github',
				}),
			})
			expect(setSpy).toHaveBeenCalledWith(expect.anything(), {
				agentId: 'ag-1',
				serverName: 'github',
				organizationId: 'org-1',
				headerName: 'X-Token',
				ciphertext: 'enc',
				iv: 'iv-1',
				now: new Date(nowMs),
			})
			expect(result).toEqual({
				configured: true,
				headerName: 'X-Token',
				updatedAt: new Date(nowMs).toISOString(),
			})
		} finally {
			encryptSpy.mockRestore()
			setSpy.mockRestore()
		}
	})

	it('setMcpServerSecretOp preserves NOT_FOUND precedence when encryption also fails', async () => {
		const encryptSpy = vi
			.spyOn(kit, 'encryptMcpHeaderSecret')
			.mockRejectedValueOnce(new Error('invalid kek'))
		try {
			await expect(
				setMcpServerSecretOp.run(
					{
						db: makeAgentLookupDb(false),
						principal: makePrincipal(),
						org: { id: 'org-1', role: 'owner' },
						mcpSecretKek: 'bad-kek',
					},
					{ agentId: 'missing', serverName: 'github', headerName: 'X-Token', secret: 'sec-1' },
				),
			).rejects.toMatchObject({ status: 'NOT_FOUND' })
		} finally {
			encryptSpy.mockRestore()
		}
	})

	it('clearMcpServerSecretOp clears the secret and returns unconfigured status', async () => {
		const clearSpy = vi.spyOn(data, 'clearMcpServerSecret').mockResolvedValueOnce(true)
		try {
			await expect(
				clearMcpServerSecretOp.run(
					{
						db: makeAgentLookupDb(true),
						principal: makePrincipal(),
						org: { id: 'org-1', role: 'admin' },
					},
					{ agentId: 'ag-1', serverName: 'github' },
				),
			).resolves.toEqual({
				configured: false,
				headerName: null,
				updatedAt: null,
			})
			expect(clearSpy).toHaveBeenCalledOnce()
		} finally {
			clearSpy.mockRestore()
		}
	})
})
