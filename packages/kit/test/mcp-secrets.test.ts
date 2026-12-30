import { describe, expect, it, vi } from 'vitest'
import {
	decryptMcpHeaderSecret,
	encryptMcpHeaderSecret,
	mcpHeaderSecretAad,
} from '../src/mcp-secrets'
import * as kit from '../src'

function base64Of(bytes: Uint8Array): string {
	let binary = ''
	for (const b of bytes) binary += String.fromCharCode(b)
	return btoa(binary)
}

function makeTestKek(fill?: number): string {
	const bytes = new Uint8Array(32)
	if (fill !== undefined) {
		bytes.fill(fill)
	} else {
		crypto.getRandomValues(bytes)
	}
	return base64Of(bytes)
}

function tamperBase64(value: string): string {
	const index = Math.floor(value.length / 2)
	const replacement = value[index] === 'A' ? 'B' : 'A'
	return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`
}

describe('MCP header secret envelope encryption', () => {
	it('is re-exported from the package index', () => {
		expect(kit.encryptMcpHeaderSecret).toBe(encryptMcpHeaderSecret)
		expect(kit.decryptMcpHeaderSecret).toBe(decryptMcpHeaderSecret)
		expect(kit.mcpHeaderSecretAad).toBe(mcpHeaderSecretAad)
	})

	const aad = mcpHeaderSecretAad({
		organizationId: 'org_1',
		agentId: 'agent_1',
		serverName: 'github',
	})

	it('binds AAD to organizationId:agentId:serverName', () => {
		expect(aad).toBe('org_1:agent_1:github')
	})

	it('round-trips a secret with AES-256-GCM and hides plaintext in the ciphertext', async () => {
		const kek = makeTestKek()
		const secret = 'Bearer ghp_super_secret_token_value'
		const encrypted = await encryptMcpHeaderSecret({ kek, plaintext: secret, aad })
		expect(encrypted.ciphertext).not.toContain(secret)
		expect(encrypted.ciphertext).not.toBe(secret)
		expect(encrypted.iv).toBeTruthy()

		const decrypted = await decryptMcpHeaderSecret({
			kek,
			ciphertext: encrypted.ciphertext,
			iv: encrypted.iv,
			aad,
		})
		expect(decrypted).toBe(secret)
	})

	it('uses a fresh random IV for each encryption', async () => {
		const kek = makeTestKek()
		const first = await encryptMcpHeaderSecret({ kek, plaintext: 'same', aad })
		const second = await encryptMcpHeaderSecret({ kek, plaintext: 'same', aad })
		expect(first.iv).not.toBe(second.iv)
		expect(first.ciphertext).not.toBe(second.ciphertext)
	})

	it('rejects tampered ciphertext, tampered IV, and wrong KEK', async () => {
		const kek = makeTestKek()
		const otherKek = makeTestKek(7)
		const encrypted = await encryptMcpHeaderSecret({ kek, plaintext: 'secret', aad })

		await expect(
			decryptMcpHeaderSecret({
				kek,
				ciphertext: tamperBase64(encrypted.ciphertext),
				iv: encrypted.iv,
				aad,
			}),
		).rejects.toThrow()

		await expect(
			decryptMcpHeaderSecret({
				kek,
				ciphertext: encrypted.ciphertext,
				iv: tamperBase64(encrypted.iv),
				aad,
			}),
		).rejects.toThrow()

		await expect(
			decryptMcpHeaderSecret({
				kek: otherKek,
				ciphertext: encrypted.ciphertext,
				iv: encrypted.iv,
				aad,
			}),
		).rejects.toThrow()
	})

	it('rejects AAD mismatch on any bound field', async () => {
		const kek = makeTestKek()
		const encrypted = await encryptMcpHeaderSecret({ kek, plaintext: 'secret', aad })
		const mismatches = [
			mcpHeaderSecretAad({ organizationId: 'org_2', agentId: 'agent_1', serverName: 'github' }),
			mcpHeaderSecretAad({ organizationId: 'org_1', agentId: 'agent_2', serverName: 'github' }),
			mcpHeaderSecretAad({ organizationId: 'org_1', agentId: 'agent_1', serverName: 'gitlab' }),
			'',
		]
		for (const wrongAad of mismatches) {
			await expect(
				decryptMcpHeaderSecret({
					kek,
					ciphertext: encrypted.ciphertext,
					iv: encrypted.iv,
					aad: wrongAad,
				}),
			).rejects.toThrow()
		}
	})

	it('rejects malformed ciphertext and IV inputs', async () => {
		const kek = makeTestKek()
		await expect(
			decryptMcpHeaderSecret({ kek, ciphertext: 'not base64!', iv: 'AAAAAAAAAAAAAAAA', aad }),
		).rejects.toThrow('Malformed encrypted MCP header secret.')
		await expect(
			decryptMcpHeaderSecret({ kek, ciphertext: 'AAAA', iv: 'AAAA', aad }),
		).rejects.toThrow('Malformed encrypted MCP header secret.')
	})

	it('validates the KEK as base64-encoded 32 bytes', async () => {
		const badKeks = [
			'',
			'not base64!',
			base64Of(new Uint8Array(16)),
			base64Of(new Uint8Array(31)),
			base64Of(new Uint8Array(33)),
		]
		for (const kek of badKeks) {
			await expect(encryptMcpHeaderSecret({ kek, plaintext: 'secret', aad })).rejects.toThrow(
				'MCP_SECRET_KEK must be a base64-encoded 32-byte key.',
			)
			await expect(
				decryptMcpHeaderSecret({ kek, ciphertext: 'AAAA', iv: 'AAAA', aad }),
			).rejects.toThrow('MCP_SECRET_KEK must be a base64-encoded 32-byte key.')
		}

		const paddedKek = `  ${makeTestKek()}  `
		const encrypted = await encryptMcpHeaderSecret({ kek: paddedKek, plaintext: 'ok', aad })
		expect(
			await decryptMcpHeaderSecret({
				kek: paddedKek,
				ciphertext: encrypted.ciphertext,
				iv: encrypted.iv,
				aad,
			}),
		).toBe('ok')
	})

	it('caches the imported AES-GCM CryptoKey across calls for the same KEK', async () => {
		const kek = makeTestKek()
		const importSpy = vi.spyOn(crypto.subtle, 'importKey')
		try {
			const enc1 = await encryptMcpHeaderSecret({ kek, plaintext: 's1', aad })
			const enc2 = await encryptMcpHeaderSecret({ kek, plaintext: 's2', aad })
			expect(
				await decryptMcpHeaderSecret({ kek, ciphertext: enc1.ciphertext, iv: enc1.iv, aad }),
			).toBe('s1')
			expect(
				await decryptMcpHeaderSecret({ kek, ciphertext: enc2.ciphertext, iv: enc2.iv, aad }),
			).toBe('s2')
			expect(importSpy).toHaveBeenCalledTimes(1)
		} finally {
			importSpy.mockRestore()
		}
	})
})
