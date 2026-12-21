// Runs db:check end to end (bun + drizzle-kit) against packages/data and against drifted copies of it.
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const dataDir = path.join(repoRoot, 'packages', 'data')
const copies: string[] = []

function dbCheck(dir = dataDir) {
	const res = spawnSync('bun', ['scripts/db/check-drizzle-migrations.ts', '--data-dir', dir], {
		cwd: repoRoot,
		encoding: 'utf8',
	})
	return { ok: res.status === 0, output: `${res.stdout}${res.stderr}` }
}

/** A copy of the data package inside it, so the copied schema still resolves drizzle-orm. */
function copyOfData(): string {
	const dir = mkdtempSync(path.join(dataDir, '.db-check-test-'))
	copies.push(dir)
	for (const entry of ['drizzle.config.ts', 'src', 'migrations']) {
		cpSync(path.join(dataDir, entry), path.join(dir, entry), { recursive: true })
	}
	return dir
}

const migration = (dir: string) => path.join(dir, 'migrations', '0000_init.sql')

afterEach(() => {
	for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('db:check', () => {
	it('passes on the committed schema and migrations', () => {
		expect(dbCheck()).toMatchObject({ ok: true })
	})

	it('fails when the schema has an ungenerated change', () => {
		const dir = copyOfData()
		appendFileSync(
			path.join(dir, 'src', 'schema.ts'),
			"\nexport const drifted = sqliteTable('drifted', { id: text('id').primaryKey() })\n",
		)
		const res = dbCheck(dir)
		expect(res.ok).toBe(false)
		expect(res.output).toContain('Schema drift')
	})

	it('fails when a migration was hand-edited away from the schema', () => {
		const dir = copyOfData()
		const sql = readFileSync(migration(dir), 'utf8')
		writeFileSync(
			migration(dir),
			sql.replace('`label` text NOT NULL,', '`label` text NOT NULL,\n\t`extra` text,'),
		)
		const res = dbCheck(dir)
		expect(res.ok).toBe(false)
		expect(res.output).toContain('table "model_catalog" differs')
	})

	it('fails when a migration writes data', () => {
		const dir = copyOfData()
		appendFileSync(
			migration(dir),
			"\n--> statement-breakpoint\nINSERT INTO `model_catalog` (`id`) VALUES ('x');\n",
		)
		const res = dbCheck(dir)
		expect(res.ok).toBe(false)
		expect(res.output).toContain('INSERT INTO')
	})
})
