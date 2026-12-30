import { describe, expect, it } from 'vitest'
import {
	type AttachmentWorkspaceFs,
	HareAttachmentStore,
	type SqlExec,
} from '../src/hare-chat-attachments'

function createFakeStore() {
	const rows = new Map<
		string,
		{
			id: string
			org_id: string
			agent_id: string
			user_id: string
			filename: string
			media_type: string
			size_bytes: number
			workspace_path: string
			created_at: number
		}
	>()
	const files = new Map<string, Uint8Array>()

	let sqlCalls = 0
	const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const query = strings.join('?')
		if (query.includes('CREATE TABLE') || query.includes('CREATE INDEX')) return []
		sqlCalls += 1
		if (query.includes('SUM(size_bytes)')) {
			const total = [...rows.values()].reduce((sum, r) => sum + r.size_bytes, 0)
			return [{ total }]
		}
		if (query.includes('INSERT INTO hare_files')) {
			const [
				id,
				org_id,
				agent_id,
				user_id,
				filename,
				media_type,
				size_bytes,
				workspace_path,
				created_at,
			] = values as [string, string, string, string, string, string, number, string, number]
			rows.set(id, {
				id,
				org_id,
				agent_id,
				user_id,
				filename,
				media_type,
				size_bytes,
				workspace_path,
				created_at,
			})
			return []
		}
		if (query.includes('DELETE FROM hare_files')) {
			const [id, org_id, agent_id, user_id] = values as [string, string, string, string]
			const r = rows.get(id)
			if (!r || r.org_id !== org_id || r.agent_id !== agent_id || r.user_id !== user_id) return []
			rows.delete(id)
			return [{ id }]
		}
		if (query.includes('ORDER BY created_at DESC')) {
			const [org_id, agent_id, user_id] = values as [string, string, string]
			return [...rows.values()]
				.filter((r) => r.org_id === org_id && r.agent_id === agent_id && r.user_id === user_id)
				.sort((a, b) => b.created_at - a.created_at)
				.map((r) => ({
					id: r.id,
					filename: r.filename,
					mediaType: r.media_type,
					size: r.size_bytes,
					workspacePath: r.workspace_path,
					createdAt: r.created_at,
				}))
		}
		if (query.includes('SELECT id FROM hare_files')) {
			const [id, org_id, agent_id, user_id] = values as [string, string, string, string]
			const r = rows.get(id)
			if (!r || r.org_id !== org_id || r.agent_id !== agent_id || r.user_id !== user_id) return []
			return [{ id: r.id }]
		}
		if (query.includes('FROM hare_files')) {
			const id = values[0] as string
			const r = rows.get(id)
			if (!r) return []
			if (values.length === 4) {
				const [, org_id, agent_id, user_id] = values as [string, string, string, string]
				if (r.org_id !== org_id || r.agent_id !== agent_id || r.user_id !== user_id) return []
				return [
					{
						id: r.id,
						filename: r.filename,
						mediaType: r.media_type,
						size: r.size_bytes,
						workspacePath: r.workspace_path,
						createdAt: r.created_at,
					},
				]
			}
			const [, org_id, agent_id] = values as [string, string, string]
			if (r.org_id !== org_id || r.agent_id !== agent_id) return []
			return [
				{
					id: r.id,
					filename: r.filename,
					mediaType: r.media_type,
					size: r.size_bytes,
					workspacePath: r.workspace_path,
				},
			]
		}
		return []
	}) as SqlExec

	const fs: AttachmentWorkspaceFs = {
		async mkdir() {},
		async writeFile(path, data) {
			files.set(path, data)
		},
		async readFile(path) {
			const data = files.get(path)
			if (!data) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
			return data
		},
		async rm(prefix) {
			for (const key of files.keys()) {
				if (key.startsWith(prefix)) files.delete(key)
			}
		},
	}

	return {
		store: new HareAttachmentStore({ sql, getFs: () => fs }),
		resetSqlCalls: () => {
			sqlCalls = 0
		},
		getSqlCalls: () => sqlCalls,
	}
}

describe('HareAttachmentStore', () => {
	it('rejects empty and oversized files', async () => {
		const { store } = createFakeStore()
		expect(
			await store.store({
				orgId: 'o1',
				agentId: 'a1',
				userId: 'u1',
				filename: 'empty.txt',
				mediaType: 'text/plain',
				bytes: new Uint8Array(0),
			}),
		).toEqual({ ok: false, message: 'File is empty.' })

		expect(
			await store.store({
				orgId: 'o1',
				agentId: 'a1',
				userId: 'u1',
				filename: 'big.bin',
				mediaType: 'application/octet-stream',
				bytes: new Uint8Array(10 * 1024 * 1024 + 1),
			}),
		).toEqual({ ok: false, message: 'File exceeds the 10 MB limit.' })
	})

	it('stores, reads, lists, and deletes attachments scoped by owner', async () => {
		const { store, resetSqlCalls, getSqlCalls } = createFakeStore()
		const payload = new TextEncoder().encode('hello hare')
		const stored = await store.store({
			orgId: 'o1',
			agentId: 'a1',
			userId: 'u1',
			filename: '../notes.txt',
			mediaType: 'text/plain',
			bytes: payload,
		})
		expect(stored.ok).toBe(true)
		if (!stored.ok) return

		expect(store.list({ orgId: 'o1', agentId: 'a1', userId: 'u1' })).toHaveLength(1)
		expect(store.list({ orgId: 'o1', agentId: 'a1', userId: 'u2' })).toHaveLength(0)

		const read = await store.read({
			orgId: 'o1',
			agentId: 'a1',
			userId: 'u1',
			fileId: stored.file.id,
		})
		expect(read?.bytes).toEqual(payload)
		expect(
			await store.read({ orgId: 'o1', agentId: 'a1', userId: 'u2', fileId: stored.file.id }),
		).toBeNull()

		resetSqlCalls()
		expect(
			await store.delete({
				orgId: 'o1',
				agentId: 'a1',
				userId: 'u2',
				fileId: stored.file.id,
			}),
		).toEqual({ deleted: false, id: stored.file.id })
		expect(getSqlCalls()).toBe(1)

		resetSqlCalls()
		const deleted = await store.delete({
			orgId: 'o1',
			agentId: 'a1',
			userId: 'u1',
			fileId: stored.file.id,
		})
		expect(deleted).toEqual({ deleted: true, id: stored.file.id })
		expect(getSqlCalls()).toBe(1)
		expect(store.list({ orgId: 'o1', agentId: 'a1', userId: 'u1' })).toHaveLength(0)
	})
})
