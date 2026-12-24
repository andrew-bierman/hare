import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { contentReports } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function authedHeaders(cookieHeaders: Headers): Headers {
	const headers = new Headers(cookieHeaders)
	headers.set('origin', BASE)
	headers.set('content-type', 'application/json')
	return headers
}

describe('POST /api/v1/reports', () => {
	it('requires authentication', async () => {
		const res = await exports.default.fetch(`${BASE}/api/v1/reports`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({ messageId: 'msg_1', conversationId: 'agent_1' }),
		})
		expect(res.status).toBe(401)
	})

	it('validates the report payload and rejects invalid input without inserting', async () => {
		const { headers, user } = await signUp('reports-invalid@example.com')

		for (const body of [
			{ conversationId: 'agent_1' },
			{ messageId: 'msg_1' },
			{ messageId: '', conversationId: 'agent_1' },
			{ messageId: 'msg_1', conversationId: 'agent_1', reason: 'not-a-reason' },
			{ messageId: 'msg_1', conversationId: 'agent_1', details: 'x'.repeat(2001) },
		]) {
			const res = await exports.default.fetch(`${BASE}/api/v1/reports`, {
				method: 'POST',
				headers: authedHeaders(headers),
				body: JSON.stringify(body),
			})
			expect(res.status, `expected 400 for ${JSON.stringify(body).slice(0, 80)}`).toBe(400)
		}

		const rows = await db
			.select()
			.from(contentReports)
			.where(eq(contentReports.reporterId, user.id))
		expect(rows).toHaveLength(0)
	})

	it('inserts a valid report into content_reports and returns its id', async () => {
		const { headers, user } = await signUp('reports-valid@example.com')

		const res = await exports.default.fetch(`${BASE}/api/v1/reports`, {
			method: 'POST',
			headers: authedHeaders(headers),
			body: JSON.stringify({
				messageId: 'msg_report_1',
				conversationId: 'agent_report_1',
				reason: 'harassment',
				details: '  threatening reply  ',
			}),
		})
		expect(res.status).toBe(200)
		const body = await res.json<{
			id: string
			status: string
			messageId: string
			conversationId: string
			createdAt: string
		}>()
		expect(body).toMatchObject({
			status: 'open',
			messageId: 'msg_report_1',
			conversationId: 'agent_report_1',
		})
		expect(body.id).toBeTruthy()
		expect(Number.isNaN(Date.parse(body.createdAt))).toBe(false)

		const [row] = await db.select().from(contentReports).where(eq(contentReports.id, body.id))
		expect(row).toMatchObject({
			id: body.id,
			reporterId: user.id,
			messageId: 'msg_report_1',
			conversationId: 'agent_report_1',
			reason: 'harassment',
			details: 'threatening reply',
			status: 'open',
		})
	})

	it('accepts agentId as the conversation identifier and defaults reason to other', async () => {
		const { headers, user } = await signUp('reports-agent-alias@example.com')

		const res = await exports.default.fetch(`${BASE}/api/v1/reports`, {
			method: 'POST',
			headers: authedHeaders(headers),
			body: JSON.stringify({ messageId: 'msg_report_2', agentId: 'agent_report_2' }),
		})
		expect(res.status).toBe(200)
		const body = await res.json<{ id: string; conversationId: string }>()
		expect(body.conversationId).toBe('agent_report_2')

		const [row] = await db.select().from(contentReports).where(eq(contentReports.id, body.id))
		expect(row).toMatchObject({
			reporterId: user.id,
			messageId: 'msg_report_2',
			conversationId: 'agent_report_2',
			reason: 'other',
			details: null,
			status: 'open',
		})
	})

	it('is registered in the operations registry and OpenAPI', async () => {
		const { operations } = await import('@hare/core')
		expect(operations.some((op) => op.name === 'reportMessage')).toBe(true)

		const res = await exports.default.fetch(`${BASE}/api/v1/openapi/json`)
		expect(res.status).toBe(200)
		const doc = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()
		expect(doc.paths['/api/v1/reports']?.post?.operationId).toBe('reportMessage')
	})
})
