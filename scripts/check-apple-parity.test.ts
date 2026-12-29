import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAppleParity, type ParityManifest } from './check-apple-parity'

const tempDirs: string[] = []

function createTempRepo(routes: string[], nativeViews: string[], manifest: ParityManifest): string {
	const tmpRoot = process.env.TMPDIR ?? path.join(os.homedir(), '.cache/hare-revamp/tmp')
	mkdirSync(tmpRoot, { recursive: true })
	const dir = mkdtempSync(path.join(tmpRoot, 'hare-apple-parity-'))
	tempDirs.push(dir)

	const routesDir = path.join(dir, 'apps/web/src/routes')
	for (const route of routes) {
		const full = path.join(routesDir, route)
		mkdirSync(path.dirname(full), { recursive: true })
		writeFileSync(full, '// route\n')
	}

	for (const view of nativeViews) {
		const full = path.join(dir, view)
		mkdirSync(path.dirname(full), { recursive: true })
		writeFileSync(full, '// swift view\n')
	}

	const manifestPath = path.join(dir, 'docs/apple-parity-allowlist.json')
	mkdirSync(path.dirname(manifestPath), { recursive: true })
	writeFileSync(manifestPath, JSON.stringify(manifest, null, '\t'))

	return dir
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()
		if (dir) rmSync(dir, { recursive: true, force: true })
	}
})

describe('checkAppleParity', () => {
	it('passes on the real repository manifest', () => {
		const result = checkAppleParity()
		expect(result.errors).toEqual([])
		expect(result.ok).toBe(true)
		expect(result.routesChecked).toBeGreaterThan(0)
	})

	it('fails when a web route is neither mapped nor allowlisted', () => {
		const dir = createTempRepo(
			['index.tsx', '_app/new-feature.tsx'],
			['apps/apple/Hare/HomeView.swift'],
			{
				mappings: {
					'index.tsx': {
						nativeViews: ['apps/apple/Hare/HomeView.swift'],
						sections: { web: ['Home'], native: ['Home'] },
					},
				},
				allowlist: {},
			},
		)

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('_app/new-feature.tsx')
	})

	it('fails when a mapped native view does not exist on disk', () => {
		const dir = createTempRepo(['index.tsx'], [], {
			mappings: {
				'index.tsx': {
					nativeViews: ['apps/apple/Hare/MissingView.swift'],
					sections: { web: ['Home'], native: ['Home'] },
				},
			},
			allowlist: {},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('MissingView.swift')
	})

	it('fails when a gap allowlist entry omits a tracking issue', () => {
		const dir = createTempRepo(['_app/admin.tsx'], [], {
			mappings: {},
			allowlist: {
				'_app/admin.tsx': {
					kind: 'gap',
					reason: 'Missing native view',
				},
			},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('#693')
	})

	it('fails when an allowlist entry has an empty reason', () => {
		const dir = createTempRepo(['privacy.tsx'], [], {
			mappings: {},
			allowlist: {
				'privacy.tsx': {
					kind: 'web-only',
					reason: '   ',
				},
			},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('non-empty "reason"')
	})

	it('fails when a manifest references a deleted web route', () => {
		const dir = createTempRepo(['index.tsx'], ['apps/apple/Hare/HomeView.swift'], {
			mappings: {
				'index.tsx': {
					nativeViews: ['apps/apple/Hare/HomeView.swift'],
					sections: { web: ['Home'], native: ['Home'] },
				},
				'_app/removed.tsx': {
					nativeViews: ['apps/apple/Hare/HomeView.swift'],
					sections: { web: ['Removed'], native: ['Removed'] },
				},
			},
			allowlist: {},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('_app/removed.tsx')
	})

	it('fails when a mapping omits its section inventory', () => {
		const dir = createTempRepo(['index.tsx'], ['apps/apple/Hare/HomeView.swift'], {
			mappings: {
				'index.tsx': {
					nativeViews: ['apps/apple/Hare/HomeView.swift'],
				} as unknown as ParityManifest['mappings'][string],
			},
			allowlist: {},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('sections')
	})

	it('fails when native sections are a subset of web sections without webOnly or openGaps', () => {
		const dir = createTempRepo(['_app/usage.tsx'], ['apps/apple/Hare/OrgViews.swift'], {
			mappings: {
				'_app/usage.tsx': {
					nativeViews: ['apps/apple/Hare/OrgViews.swift'],
					sections: {
						web: ['Overview', 'Ledger', 'BYOK usage summary'],
						native: ['Overview', 'Ledger'],
					},
				},
			},
			allowlist: {},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(false)
		expect(result.errors[0]).toContain('BYOK usage summary')
	})

	it('passes when missing native sections are explicitly tracked in openGaps or webOnly', () => {
		const dir = createTempRepo(['_app/usage.tsx'], ['apps/apple/Hare/OrgViews.swift'], {
			mappings: {
				'_app/usage.tsx': {
					nativeViews: ['apps/apple/Hare/OrgViews.swift'],
					sections: {
						web: ['Overview', 'Ledger', 'BYOK usage summary', 'Export CSV'],
						native: ['Overview', 'Ledger'],
						openGaps: [
							{
								section: 'BYOK usage summary',
								issue: '#693',
								reason: 'Tracked for PR 2',
							},
						],
						webOnly: [
							{
								section: 'Export CSV',
								reason: 'Web-only download helper',
							},
						],
					},
				},
			},
			allowlist: {},
		})

		const result = checkAppleParity({ root: dir })
		expect(result.ok).toBe(true)
		expect(result.errors).toEqual([])
	})
})
