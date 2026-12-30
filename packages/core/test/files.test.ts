// End-to-end core API tests for org-scoped chat file upload, download, list, and delete.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { bytesToBase64 } from '@hare/kit'
import { beforeAll, describe, expect, it } from 'vitest'
import { type AgentFileMeta, type AgentFileStore, createApi, type Principal } from '../src'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n')
const CSV_BYTES = new TextEncoder().encode('name,score\nada,100\n')
const HTML_BYTES = new TextEncoder().encode('<!doctype html><script>alert(1)</script>')

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

function createMemoryFileStore(): AgentFileStore {
	const items = new Map<string, { meta: AgentFileMeta; bytes: Uint8Array; ownerKey: string }>()
	const ownerKeyOf = (o: { orgId: string; agentId: string; userId: string }) =>
		`${o.orgId}:${o.agentId}:${o.userId}`

	return {
		async upload(input) {
			const id = `file_${crypto.randomUUID()}`
			const meta: AgentFileMeta = {
				id,
				filename: input.filename,
				mediaType: input.mediaType,
				size: input.bytes.byteLength,
				url: `${input.origin}/api/v1/orgs/${input.orgId}/agents/${input.agentId}/files/${id}`,
				workspacePath: `/workspace/uploads/${id}/${input.filename}`,
				createdAt: '2026-12-27T00:00:00.000Z',
			}
			items.set(id, { meta, bytes: new Uint8Array(input.bytes), ownerKey: ownerKeyOf(input) })
			return meta
		},
		async download(input) {
			const entry = items.get(input.fileId)
			if (!entry || entry.ownerKey !== ownerKeyOf(input)) return null
			return { meta: entry.meta, bytes: entry.bytes }
		},
		async list(input) {
			const key = ownerKeyOf(input)
			return [...items.values()].filter((e) => e.ownerKey === key).map((e) => e.meta)
		},
		async delete(input) {
			const entry = items.get(input.fileId)
			if (!entry || entry.ownerKey !== ownerKeyOf(input)) {
				return { deleted: false, id: input.fileId }
			}
			items.delete(input.fileId)
			return { deleted: true, id: input.fileId }
		},
	}
}

async function seedTenant(options?: { agentStatus?: 'active' | 'suspended' }) {
	const suffix = crypto.randomUUID().slice(0, 8)
	const userId = `u_${suffix}`
	const orgId = `org_${suffix}`
	const agentId = `agent_${suffix}`
	const now = new Date()
	await db.insert(user).values({
		id: userId,
		name: 'File Tester',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(organization).values({
		id: orgId,
		name: `Org ${suffix}`,
		slug: `org-${suffix}`,
		createdAt: now,
	})
	await db.insert(member).values({
		id: `mem_${suffix}`,
		organizationId: orgId,
		userId,
		role: 'member',
		createdAt: now,
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Files Agent',
		templateId: 'assistant',
		status: options?.agentStatus ?? 'active',
		createdBy: userId,
		createdAt: now,
	})
	const principal: Principal = {
		user: { id: userId, name: 'File Tester', email: `${userId}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
	return { userId, orgId, agentId, principal }
}

describe('chat file attachment routes (/api/v1/orgs/:orgId/agents/:agentId/files)', () => {
	it('uploads via multipart and JSON, serves with safe Content-Disposition, lists, and deletes', async () => {
		const fx = await seedTenant()
		const files = createMemoryFileStore()
		const api = createApi({ db, files, principal: async () => fx.principal })

		// 1. Multipart upload of a PNG image.
		const form = new FormData()
		form.append('file', new File([PNG_BYTES], 'shot.png', { type: 'image/png' }))
		form.append('filename', '../shot "1".png')
		const uploadRes = await api.handle(
			new Request(`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files`, {
				method: 'POST',
				body: form,
			}),
		)
		expect(uploadRes.status).toBe(200)
		const pngMeta = (await uploadRes.json()) as AgentFileMeta
		expect(pngMeta.id).toMatch(/^file_/)
		expect(pngMeta.filename).toBe('shot 1.png')
		expect(pngMeta.mediaType).toBe('image/png')
		expect(pngMeta.size).toBe(PNG_BYTES.byteLength)
		expect(pngMeta.url).toBe(
			`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files/${pngMeta.id}`,
		)

		// 2. Inline download of PNG carries strict security headers; ?download=1 forces attachment.
		const inlineRes = await api.handle(new Request(pngMeta.url))
		expect(inlineRes.status).toBe(200)
		expect(inlineRes.headers.get('content-type')).toBe('image/png')
		expect(inlineRes.headers.get('content-disposition')).toMatch(/^inline; filename="shot 1\.png"/)
		expect(inlineRes.headers.get('x-content-type-options')).toBe('nosniff')
		expect(inlineRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
		expect(inlineRes.headers.get('cache-control')).toBe('private, no-store')
		expect(new Uint8Array(await inlineRes.arrayBuffer())).toEqual(PNG_BYTES)

		const forcedDownloadRes = await api.handle(new Request(`${pngMeta.url}?download=1`))
		expect(forcedDownloadRes.headers.get('content-disposition')).toMatch(/^attachment;/)

		// 3. JSON base64 upload of HTML forces Content-Disposition: attachment (never inline XSS).
		const htmlRes = await api.handle(
			new Request(`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					filename: 'page.html',
					mediaType: 'text/html',
					contentBase64: bytesToBase64(HTML_BYTES),
				}),
			}),
		)
		expect(htmlRes.status).toBe(200)
		const htmlMeta = (await htmlRes.json()) as AgentFileMeta
		const htmlGet = await api.handle(new Request(htmlMeta.url))
		expect(htmlGet.status).toBe(200)
		expect(htmlGet.headers.get('content-disposition')).toMatch(/^attachment;/)
		expect(htmlGet.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")

		// 4. List & delete.
		const listRes = await api.handle(
			new Request(`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files`),
		)
		expect(listRes.status).toBe(200)
		const listed = (await listRes.json()) as { files: AgentFileMeta[] }
		expect(listed.files.map((f) => f.id).sort()).toEqual([pngMeta.id, htmlMeta.id].sort())

		const delRes = await api.handle(new Request(pngMeta.url, { method: 'DELETE' }))
		expect(delRes.status).toBe(200)
		expect(await delRes.json()).toEqual({ deleted: true, id: pngMeta.id })
		expect((await api.handle(new Request(pngMeta.url))).status).toBe(404)
	})

	it('enforces org isolation, auth, MIME validation, magic bytes, and suspended agent blocks', async () => {
		const orgA = await seedTenant()
		const orgB = await seedTenant()
		const suspended = await seedTenant({ agentStatus: 'suspended' })
		const files = createMemoryFileStore()

		// Unauthenticated -> 401.
		const anonApi = createApi({ db, files, principal: async () => null })
		const anonRes = await anonApi.handle(
			new Request(`${BASE}/api/v1/orgs/${orgA.orgId}/agents/${orgA.agentId}/files`),
		)
		expect(anonRes.status).toBe(401)

		const apiA = createApi({ db, files, principal: async () => orgA.principal })
		const apiB = createApi({ db, files, principal: async () => orgB.principal })

		// Upload PDF in org A.
		const okPdf = await apiA.handle(
			new Request(`${BASE}/api/v1/orgs/${orgA.orgId}/agents/${orgA.agentId}/files`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					filename: 'spec.pdf',
					mediaType: 'application/pdf',
					contentBase64: bytesToBase64(PDF_BYTES),
				}),
			}),
		)
		expect(okPdf.status).toBe(200)
		const pdfMeta = (await okPdf.json()) as AgentFileMeta

		// Org B member cannot read org A's file (403) and cannot reference org A's agent under org B (404).
		expect((await apiB.handle(new Request(pdfMeta.url))).status).toBe(403)
		expect(
			(
				await apiB.handle(
					new Request(`${BASE}/api/v1/orgs/${orgB.orgId}/agents/${orgA.agentId}/files`),
				)
			).status,
		).toBe(404)

		// Spoofed PNG magic bytes rejected with 400.
		const badPng = await apiA.handle(
			new Request(`${BASE}/api/v1/orgs/${orgA.orgId}/agents/${orgA.agentId}/files`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					filename: 'fake.png',
					mediaType: 'image/png',
					contentBase64: bytesToBase64(CSV_BYTES),
				}),
			}),
		)
		expect(badPng.status).toBe(400)

		// Unsupported SVG/executable rejected with 400.
		const badSvg = await apiA.handle(
			new Request(`${BASE}/api/v1/orgs/${orgA.orgId}/agents/${orgA.agentId}/files`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					filename: 'icon.svg',
					mediaType: 'image/svg+xml',
					contentBase64: bytesToBase64(new TextEncoder().encode('<svg/>')),
				}),
			}),
		)
		expect(badSvg.status).toBe(400)

		// Suspended agent rejects uploads (403).
		const suspendedApi = createApi({ db, files, principal: async () => suspended.principal })
		const suspendedRes = await suspendedApi.handle(
			new Request(`${BASE}/api/v1/orgs/${suspended.orgId}/agents/${suspended.agentId}/files`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					filename: 'data.csv',
					mediaType: 'text/csv',
					contentBase64: bytesToBase64(CSV_BYTES),
				}),
			}),
		)
		expect(suspendedRes.status).toBe(403)
	})

	it('never joins agent_versions on upload, download, list, or delete', async () => {
		const fx = await seedTenant()
		const files = createMemoryFileStore()
		const queries: string[] = []
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'prepare') {
					return (sql: string) => {
						queries.push(sql)
						return target.prepare(sql)
					}
				}
				const value = Reflect.get(target, prop, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const api = createApi({ db: createDb(wrappedD1), files, principal: async () => fx.principal })

		const uploadRes = await api.handle(
			new Request(`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					filename: 'data.csv',
					mediaType: 'text/csv',
					contentBase64: bytesToBase64(CSV_BYTES),
				}),
			}),
		)
		expect(uploadRes.status).toBe(200)
		const meta = (await uploadRes.json()) as AgentFileMeta
		expect(queries.some((sql) => sql.includes('agent_versions'))).toBe(false)

		for (const req of [
			new Request(meta.url),
			new Request(`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files`),
			new Request(meta.url, { method: 'DELETE' }),
		]) {
			queries.length = 0
			const res = await api.handle(req)
			expect(res.status).toBe(200)
			expect(queries.some((sql) => sql.includes('agent_versions'))).toBe(false)
			expect(queries.some((sql) => sql.includes('org_billing'))).toBe(false)
		}

		// When file storage is unconfigured, file routes fail fast before querying agents/org_billing.
		const unconfiguredApi = createApi({
			db: createDb(wrappedD1),
			principal: () => Promise.resolve(fx.principal),
		})
		queries.length = 0
		const unconfiguredList = await unconfiguredApi.handle(
			new Request(`${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/files`),
		)
		expect(unconfiguredList.status).toBe(400)
		expect(queries.some((sql) => sql.includes('"agents"'))).toBe(false)
	})
})
