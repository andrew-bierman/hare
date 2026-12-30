// Tests PR migration immutability & incremental D1 apply checks against temporary git repos.
import { spawnSync } from 'node:child_process'
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findMigrationImmutabilityViolations, runPrMigrationChecks } from './check-pr-migrations'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const tempDirs: string[] = []

function scratchParent(): string {
	const dir = path.join(os.homedir(), '.cache', 'hare', 'tmp')
	mkdirSync(dir, { recursive: true })
	return dir
}

// Under a git hook GIT_DIR points at this repository, so every git call below, and in the script
// under test, would act on it instead of the fixture. `git config user.name` then wrote "Test User"
// into its shared config, and real commits from every worktree carried that name.
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) {
	delete process.env[key]
}
// Fixture commits take their identity from the environment, never from git config.
const gitEnv: NodeJS.ProcessEnv = {
	...process.env,
	GIT_AUTHOR_NAME: 'fixture',
	GIT_AUTHOR_EMAIL: 'fixture@fixture.local',
	GIT_COMMITTER_NAME: 'fixture',
	GIT_COMMITTER_EMAIL: 'fixture@fixture.local',
}

function git(cwd: string, ...args: string[]): void {
	const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv })
	if (res.status !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
	}
}

function createTempMigrationRepo(): string {
	const dir = mkdtempSync(path.join(scratchParent(), 'pr-mig-test-'))
	tempDirs.push(dir)
	git(dir, 'init', '-b', 'main')

	mkdirSync(path.join(dir, 'packages', 'data'), { recursive: true })
	cpSync(
		path.join(repoRoot, 'packages', 'data', 'migrations'),
		path.join(dir, 'packages', 'data', 'migrations'),
		{
			recursive: true,
		},
	)
	cpSync(
		path.join(repoRoot, 'packages', 'data', 'wrangler.jsonc'),
		path.join(dir, 'packages', 'data', 'wrangler.jsonc'),
	)
	git(dir, 'add', '.')
	git(dir, 'commit', '-m', 'base migrations')
	git(dir, 'checkout', '-b', 'pr-branch')
	return dir
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('db:check:pr', () => {
	it('passes when a new incremental migration is added without touching base files', () => {
		const dir = createTempMigrationRepo()
		const migDir = path.join(dir, 'packages', 'data', 'migrations')
		writeFileSync(
			path.join(migDir, '9999_test_add_table.sql'),
			'CREATE TABLE `pr_guard_test` (`id` text PRIMARY KEY NOT NULL);\n',
		)
		const journalPath = path.join(migDir, 'meta', '_journal.json')
		const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
			entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[]
		}
		journal.entries.push({
			idx: journal.entries.length,
			version: '6',
			when: 1766534400000,
			tag: '9999_test_add_table',
			breakpoints: true,
		})
		writeFileSync(journalPath, `${JSON.stringify(journal, null, '\t')}\n`)
		writeFileSync(path.join(migDir, 'meta', '9999_snapshot.json'), '{}\n')
		git(dir, 'add', '.')
		git(dir, 'commit', '-m', 'add incremental migration')

		expect(() => runPrMigrationChecks('main', dir)).not.toThrow()
	}, 60_000)

	it('fails when an existing SQL migration is modified', () => {
		const dir = createTempMigrationRepo()
		const sqlPath = path.join(dir, 'packages', 'data', 'migrations', '0000_init.sql')
		writeFileSync(sqlPath, `${readFileSync(sqlPath, 'utf8')}\n-- edited\n`)
		git(dir, 'add', '.')
		git(dir, 'commit', '-m', 'edit 0000_init.sql')

		const violations = findMigrationImmutabilityViolations('main', dir)
		expect(violations).toHaveLength(1)
		expect(violations[0]).toContain('0000_init.sql')
	})

	it('fails when an existing snapshot JSON is deleted', () => {
		const dir = createTempMigrationRepo()
		unlinkSync(path.join(dir, 'packages', 'data', 'migrations', 'meta', '0000_snapshot.json'))
		git(dir, 'add', '.')
		git(dir, 'commit', '-m', 'delete snapshot')

		const violations = findMigrationImmutabilityViolations('main', dir)
		expect(violations).toHaveLength(1)
		expect(violations[0]).toContain('0000_snapshot.json')
	})

	it('fails when an existing SQL migration is renamed', () => {
		const dir = createTempMigrationRepo()
		git(
			dir,
			'mv',
			'packages/data/migrations/0001_fearless_whiplash.sql',
			'packages/data/migrations/0001_renamed.sql',
		)
		git(dir, 'commit', '-m', 'rename migration')

		const violations = findMigrationImmutabilityViolations('main', dir)
		expect(violations).toHaveLength(1)
		expect(violations[0]).toContain('0001_fearless_whiplash.sql')
	})
})
