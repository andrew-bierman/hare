// db:check against the table rebuild drizzle-kit really generates for a changed column default. On D1 that
// rebuild's DROP TABLE cascades (PRAGMA foreign_keys=OFF does nothing there) and takes triggers with it.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const dataDir = path.join(repoRoot, 'packages', 'data')
const copies: string[] = []

afterEach(() => {
	for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** db:check's output for a copy of packages/data with `from` changed to `to` and its migration generated. */
function checkSchemaChange(options: { from: string; to: string }) {
	const dir = mkdtempSync(path.join(dataDir, '.db-check-test-'))
	copies.push(dir)
	for (const entry of ['drizzle.config.ts', 'src', 'migrations']) {
		cpSync(path.join(dataDir, entry), path.join(dir, entry), { recursive: true })
	}
	const schema = path.join(dir, 'src', 'schema.ts')
	const source = readFileSync(schema, 'utf8')
	expect(source).toContain(options.from)
	writeFileSync(schema, source.replace(options.from, options.to))
	const generated = spawnSync(
		path.join(dataDir, 'node_modules', '.bin', 'drizzle-kit'),
		['generate', '--dialect=sqlite', '--schema=src/*schema.ts', '--out=migrations'],
		{ cwd: dir, encoding: 'utf8' },
	)
	expect(generated.status, generated.stderr).toBe(0)
	const res = spawnSync('bun', ['scripts/db/check-drizzle-migrations.ts', '--data-dir', dir], {
		cwd: repoRoot,
		encoding: 'utf8',
	})
	return { ok: res.status === 0, output: `${res.stdout}${res.stderr}` }
}

it('should fail when a migration rebuilds a table whose rows others cascade from', () => {
	const res = checkSchemaChange({ from: ".default('chat')", to: ".default('other')" })
	expect(res.ok).toBe(false)
	expect(res.output).toMatch(/rebuilds "agents", which .*agent_versions/)
})

it('should fail when a rebuild loses the append-only triggers', () => {
	const res = checkSchemaChange({
		from: "adjusts: text('adjusts'),",
		to: "adjusts: text('adjusts').default(''),",
	})
	expect(res.ok).toBe(false)
	expect(res.output).toContain('drops trigger "ledger_entries_no_delete"')
})

it('should pass a rebuild of a table nothing references', () => {
	const res = checkSchemaChange({ from: ".default('UTC')", to: ".default('Etc/UTC')" })
	expect(res, res.output).toMatchObject({ ok: true })
})
