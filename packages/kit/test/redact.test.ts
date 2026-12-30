import { describe, expect, it } from 'vitest'
import { REDACTED, redact } from '../src/redact'

describe('redact', () => {
	it.each([
		['an Anthropic key', `key sk-ant-api03-${'x'.repeat(24)} end`],
		['an OpenAI project key', `sk-proj-${'Ab1'.repeat(8)}`],
		['a Slack bot token', 'xoxb-1234567890-abcdefghij'],
		['a classic GitHub token', `ghp_${'a'.repeat(36)}`],
		['a fine-grained GitHub token', `github_pat_${'A1_'.repeat(10)}`],
		['an AWS access key id', 'AKIAABCDEFGHIJKLMNOP'],
		['a PEM block', '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----'],
		['a JSON-escaped PEM block', '-----BEGIN PRIVATE KEY-----\\nMIIB\\n-----END PRIVATE KEY-----'],
	])('masks %s', (_name, text) => {
		const out = redact(text)
		expect(out).toContain(REDACTED)
		expect(out).not.toMatch(/sk-|xoxb-|ghp_|github_pat_|AKIA|MIIB/)
	})

	it('keeps the Bearer scheme and masks the token', () => {
		expect(redact('Authorization: Bearer abc.def-ghi_jkl')).toBe(
			`Authorization: Bearer ${REDACTED}`,
		)
	})

	it('masks configured secret values, also as they appear inside JSON', () => {
		const secret = 'pa"ss\\word-123'
		const json = JSON.stringify({ value: secret })
		expect(redact(`raw ${secret}`, [secret])).toBe(`raw ${REDACTED}`)
		expect(redact(json, [secret])).toBe(JSON.stringify({ value: REDACTED }))
	})

	it('masks a whole value when a shorter configured value is part of it, in either order', () => {
		const short = 'tok-abc123'
		const long = `${short}-private-tail`
		for (const secrets of [
			[short, long],
			[long, short],
		]) {
			expect(redact(`a ${long} b ${short}`, secrets)).toBe(`a ${REDACTED} b ${REDACTED}`)
		}
	})

	it('ignores missing and very short configured values and leaves plain text alone', () => {
		const text = 'The build on main failed at step 3.'
		expect(redact(text, [undefined, '', 'a'])).toBe(text)
	})

	it('handles repeated unclosed PEM headers in linear time', () => {
		const text = '-----BEGIN  -----'.repeat(2000)
		expect(redact(text)).toBe(text)
	})

	it('handles empty strings and masks multiple distinct token shapes in one pass', () => {
		expect(redact('')).toBe('')
		expect(redact('', ['some-long-secret'])).toBe('')
		const mixed = `openai=sk-proj-${'a1'.repeat(10)} slack=xoxb-1234567890-xyz gh=ghp_${'b'.repeat(24)} aws=ASIA0123456789ABCDEF`
		expect(redact(mixed)).toBe(
			`openai=${REDACTED} slack=${REDACTED} gh=${REDACTED} aws=${REDACTED}`,
		)
	})

	it('deduplicates repeated configured secrets and skips JSON escaping for plain ASCII secrets', () => {
		const plain = 'my-custom-secret-999'
		const quoted = 'my-"quoted"-secret'
		expect(
			redact(`a=${plain} b=${quoted} c=${JSON.stringify(quoted)}`, [plain, plain, quoted]),
		).toBe(`a=${REDACTED} b=${REDACTED} c="${REDACTED}"`)
	})
})
