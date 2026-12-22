import { describe, expect, it } from 'vitest'
import {
	maskEndpointCredentials,
	mcpUrlProblem,
	normalizeMcpHost,
	otlpEndpointProblem,
} from './mcp-url'

describe('normalizeMcpHost', () => {
	it('extracts lowercased hostnames from bare hosts and URL origins', () => {
		expect(normalizeMcpHost('Hare.Example.COM.')).toBe('hare.example.com')
		expect(normalizeMcpHost('https://Hare-Agents.Example.COM:8443/path')).toBe(
			'hare-agents.example.com',
		)
		expect(normalizeMcpHost('hare.example.com:8787')).toBe('hare.example.com')
		expect(normalizeMcpHost('   ')).toBe('')
		expect(normalizeMcpHost('https://[invalid')).toBe('')
	})
})

describe('mcpUrlProblem', () => {
	const hosted = {
		hareHosts: ['hare.biermancollective.com', 'hare-agents.biermancollective.com'],
	}

	it('allows sibling subdomains and the apex of biermancollective.com', () => {
		expect(mcpUrlProblem('https://pigeon.biermancollective.com/mcp', hosted)).toBeNull()
		expect(mcpUrlProblem('https://biermancollective.com/mcp', hosted)).toBeNull()
	})

	it('refuses configured hare hosts, their subdomains, and api.cloudflare.com', () => {
		expect(mcpUrlProblem('https://hare.biermancollective.com/mcp', hosted)).toMatch('hare')
		expect(mcpUrlProblem('https://mcp.hare.biermancollective.com/mcp', hosted)).toMatch('hare')
		expect(mcpUrlProblem('https://hare-agents.biermancollective.com/mcp', hosted)).toMatch('hare')
		expect(mcpUrlProblem('https://sub.hare-agents.biermancollective.com/mcp', hosted)).toMatch(
			'hare',
		)
		expect(mcpUrlProblem('https://api.cloudflare.com/client/v4', hosted)).toMatch('hare')
		expect(mcpUrlProblem('https://sub.api.cloudflare.com/mcp', hosted)).toMatch('hare')
	})

	it('supports self-hosted deployments with other domains', () => {
		const selfHost = {
			hareHosts: ['https://hare.acme.dev', 'https://agents.acme.dev:8443'],
		}
		expect(mcpUrlProblem('https://hare.acme.dev/mcp', selfHost)).toMatch('hare')
		expect(mcpUrlProblem('https://agents.acme.dev/mcp', selfHost)).toMatch('hare')
		expect(mcpUrlProblem('https://api.cloudflare.com/client/v4', selfHost)).toMatch('hare')
		expect(mcpUrlProblem('https://pigeon.acme.dev/mcp', selfHost)).toBeNull()
		expect(mcpUrlProblem('https://hare.biermancollective.com/mcp', selfHost)).toBeNull()
	})

	it('keeps existing https, IP, and private hostname checks', () => {
		expect(mcpUrlProblem('not a url', hosted)).toMatch('Not a URL')
		expect(mcpUrlProblem('http://mcp.example.org/mcp', hosted)).toMatch('https')
		expect(mcpUrlProblem('https://10.0.0.1/mcp', hosted)).toMatch('IP')
		expect(mcpUrlProblem('https://[::1]/mcp', hosted)).toMatch('IP')
		expect(mcpUrlProblem('https://localhost/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://sub.localhost/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://mcp.internal/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://mcp.local/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://mcp.lan/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://mcp.home.arpa/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://intranet/mcp', hosted)).toMatch('public')
		expect(mcpUrlProblem('https://user:pass@mcp.example.org/mcp', hosted)).toMatch('credentials')
		expect(mcpUrlProblem('https://token@mcp.example.org/mcp', hosted)).toMatch('credentials')
	})
})

describe('otlpEndpointProblem', () => {
	const hosted = {
		hareHosts: ['hare.biermancollective.com', 'hare-agents.biermancollective.com'],
	}

	it('allows public https endpoints without credentials', () => {
		expect(otlpEndpointProblem('https://otel.example.com/v1/traces', hosted)).toBeNull()
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?dataset=prod', hosted),
		).toBeNull()
	})

	it('rejects userinfo and secret-looking query strings', () => {
		expect(otlpEndpointProblem('https://user:pass@otel.example.com/v1/traces', hosted)).toMatch(
			'credentials',
		)
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?token=supersecret', hosted),
		).toMatch('query string')
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?api_key=abc123', hosted),
		).toMatch('query string')
		expect(otlpEndpointProblem('https://otel.example.com/v1/traces?secret=xyz', hosted)).toMatch(
			'query string',
		)
		expect(
			otlpEndpointProblem(
				'https://otel.example.com/v1/traces?foo=sk-proj-1234567890abcdef1234567890',
				hosted,
			),
		).toMatch('query string')
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?api-key=abc123', hosted),
		).toMatch('query string')
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?x_api-key=abc123', hosted),
		).toMatch('query string')
		expect(otlpEndpointProblem('https://otel.example.com/v1/traces?x-auth=abc123', hosted)).toMatch(
			'query string',
		)
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?hmac_sig=abc123', hosted),
		).toMatch('query string')
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?x-signature=abc123', hosted),
		).toMatch('query string')
		expect(
			otlpEndpointProblem('https://otel.example.com/v1/traces?author=alice', hosted),
		).toBeNull()
	})

	it('rejects URL fragments', () => {
		expect(otlpEndpointProblem('https://otel.example.com/v1/traces#secret=abc123', hosted)).toMatch(
			'fragment',
		)
		expect(otlpEndpointProblem('https://otel.example.com/v1/traces#', hosted)).toMatch('fragment')
	})
})

describe('maskEndpointCredentials', () => {
	it('masks userinfo, secret-looking query parameters, and strips fragments', () => {
		expect(
			maskEndpointCredentials(
				'https://user:pass@otel.example.com/v1/traces?token=supersecret&dataset=prod',
			),
		).toBe('https://***:***@otel.example.com/v1/traces?token=***&dataset=prod')
		expect(
			maskEndpointCredentials(
				'https://otel.example.com/v1/traces?api-key=abc&x_auth=def&hmac_sig=ghi#secret=frag',
			),
		).toBe('https://otel.example.com/v1/traces?api-key=***&x_auth=***&hmac_sig=***')
		expect(maskEndpointCredentials('https://otel.example.com/v1/traces')).toBe(
			'https://otel.example.com/v1/traces',
		)
	})
})
