// db:check: the committed migrations in packages/data/migrations match packages/data/src/schema.ts, and no
// migration writes data. Adapted from openmemory scripts/check-drizzle-migrations.ts.
//   (a) drizzle-kit check: journal, snapshots and SQL files agree.
//   (b) drizzle-kit generate into a scratch copy emits nothing: the schema has no ungenerated drift.
//   (c) The SQL files, applied to an empty SQLite, give the same tables, columns, indexes and FKs as
//       `drizzle-kit export` of the schema: nobody hand-edited the generated DDL.
//   (e) No migration rebuilds a table other tables reference, or loses a trigger: D1 ignores
//       `PRAGMA foreign_keys=OFF`, so drizzle-kit's `DROP TABLE` runs ON DELETE CASCADE on the live rows.
//   (d) Checked first: no INSERT, REPLACE, UPDATE … SET or DELETE FROM outside trigger bodies: migrations are schema only.
import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '../..')

export interface CheckOptions {
	/**
	 * The drizzle-kit project dir (holds drizzle.config.ts, src/schema.ts and migrations/). It must sit inside
	 * packages/data so the schema resolves drizzle-orm.
	 */
	dataDir?: string
}

/** Never /tmp (RAM on dev machines). */
function scratchRoot(): string {
	const fromEnv = process.env.TMPDIR?.trim()
	const dir =
		fromEnv && !path.resolve(fromEnv).startsWith('/tmp')
			? fromEnv
			: path.join(os.homedir(), '.cache', 'hare', 'tmp')
	mkdirSync(dir, { recursive: true })
	return dir
}

function drizzleKit(cwd: string, args: string[]): string {
	const bin = path.join(repoRoot, 'packages', 'data', 'node_modules', '.bin', 'drizzle-kit')
	const res = spawnSync(bin, args, {
		cwd,
		encoding: 'utf8',
		env: { ...process.env, TMPDIR: scratchRoot() },
	})
	if (res.status !== 0) {
		throw new Error(
			`drizzle-kit ${args.join(' ')} failed:\n${[res.stdout, res.stderr].join('\n').trim()}`,
		)
	}
	return res.stdout
}

/** Strips comments and string literals so keyword scans see only SQL structure. */
export function stripSql(source: string): string {
	return source
		.replace(/--[^\n]*/g, ' ')
		.replace(/\/\*[\s\S]*?\*\//g, ' ')
		.replace(/'(?:[^']|'')*'/g, "''")
}

/** DML statements found outside `CREATE TRIGGER … END` bodies. */
export function findDml(source: string): string[] {
	const outsideTriggers = stripSql(source)
		.replace(/CREATE\s+TRIGGER[\s\S]*?\bEND\b/gi, ' ')
		// drizzle-kit's table rebuild (column default/constraint changes) copies rows into
		// `__new_<table>` from `<table>`: a schema change, not a data write.
		.replace(/INSERT\s+INTO\s+`__new_(\w+)`[^;]*?\bFROM\s+`\1`/gi, ' ')
	const dml =
		/\b(INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|DELETE\s+FROM|UPDATE\s+(?:OR\s+\w+\s+)?[`"\w]+\s+SET)\b/gi
	return [...outsideTriggers.matchAll(dml)].map(
		(m) => m[1]?.replace(/\s+/g, ' ').toUpperCase() ?? '',
	)
}

type Shape = Record<string, { columns: unknown[]; indexes: unknown[]; foreignKeys: unknown[] }>

function introspect(sqlText: string): Shape {
	const db = new Database(':memory:')
	try {
		db.exec(sqlText)
		const tables = db
			.query<{ name: string }, []>(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
			)
			.all()
		const shape: Shape = {}
		for (const { name } of tables) {
			const indexes = db
				.query<{ name: string; unique: number; partial: number }, []>(
					`PRAGMA index_list("${name}")`,
				)
				.all()
				.filter((i) => !i.name.startsWith('sqlite_autoindex_'))
				.map((i) => ({
					...i,
					columns: db
						.query(`PRAGMA index_info("${i.name}")`)
						.all()
						.map((c) => (c as { name: string }).name),
				}))
				.sort((a, b) => a.name.localeCompare(b.name))
			shape[name] = {
				columns: db.query(`PRAGMA table_info("${name}")`).all(),
				indexes,
				foreignKeys: db.query(`PRAGMA foreign_key_list("${name}")`).all(),
			}
		}
		return shape
	} finally {
		db.close()
	}
}

/** Rebuilds that delete or orphan rows on D1, and triggers a migration drops without saying so. */
function findUnsafeRebuilds(migrations: { file: string; source: string }[]): string[] {
	const db = new Database(':memory:')
	const names = (type: 'table' | 'trigger') =>
		db
			.query<{ name: string }, [string]>('SELECT name FROM sqlite_master WHERE type = ?')
			.all(type)
			.map((r) => r.name)
	const problems: string[] = []
	try {
		for (const { file, source } of migrations) {
			const triggersBefore = names('trigger')
			db.exec(source)
			const statements = stripSql(source)
			const dropped = (kind: 'TABLE' | 'TRIGGER') =>
				[
					...statements.matchAll(
						new RegExp(`DROP\\s+${kind}\\s+(?:IF\\s+EXISTS\\s+)?[\`"]?(\\w+)`, 'gi'),
					),
				].map((m) => m[1] ?? '')
			const tables = names('table')
			for (const table of dropped('TABLE').filter((t) => tables.includes(t))) {
				const children = tables.filter((child) =>
					db
						.query<{ table: string }, []>(`PRAGMA foreign_key_list("${child}")`)
						.all()
						.some((fk) => fk.table === table),
				)
				if (children.length > 0) {
					problems.push(
						`${file}: rebuilds "${table}", which ${children.join(', ')} reference; on D1 the DROP TABLE applies their ON DELETE action`,
					)
				}
			}
			const kept = new Set([...names('trigger'), ...dropped('TRIGGER')])
			for (const trigger of triggersBefore.filter((t) => !kept.has(t))) {
				problems.push(`${file}: drops trigger "${trigger}" with its table; create it again`)
			}
		}
		return problems
	} finally {
		db.close()
	}
}

export function runDrizzleMigrationChecks(options: CheckOptions = {}): { migrations: number } {
	const dataDir = options.dataDir ?? path.join(repoRoot, 'packages', 'data')
	const migrationsDir = path.join(dataDir, 'migrations')
	const sqlFiles = readdirSync(migrationsDir)
		.filter((f) => f.endsWith('.sql'))
		.sort()
	const journal = JSON.parse(
		readFileSync(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8'),
	) as {
		entries: { tag: string }[]
	}
	const tags = journal.entries.map((e) => `${e.tag}.sql`)
	if (JSON.stringify(tags) !== JSON.stringify(sqlFiles)) {
		throw new Error(
			`Migration files ${sqlFiles.join(', ')} do not match the journal (${tags.join(', ')}).`,
		)
	}

	// (d) first: the later steps execute the SQL
	const dml = sqlFiles.flatMap((f) =>
		findDml(readFileSync(path.join(migrationsDir, f), 'utf8')).map((kw) => `${f}: ${kw}`),
	)
	if (dml.length > 0)
		throw new Error(`Data statements in migrations (schema only):\n- ${dml.join('\n- ')}`)

	// (e)
	const unsafe = findUnsafeRebuilds(
		sqlFiles.map((file) => ({
			file,
			source: readFileSync(path.join(migrationsDir, file), 'utf8'),
		})),
	)
	if (unsafe.length > 0) throw new Error(`Unsafe table rebuild:\n- ${unsafe.join('\n- ')}`)

	// (a)
	drizzleKit(dataDir, ['check'])

	// (b) generate into a scratch copy of migrations/, inside dataDir so drizzle-orm resolves.
	const scratch = mkdtempSync(path.join(dataDir, '.db-check-'))
	try {
		cpSync(migrationsDir, scratch, { recursive: true })
		drizzleKit(dataDir, [
			'generate',
			'--dialect=sqlite',
			'--schema=src/*schema.ts',
			`--out=${path.basename(scratch)}`,
		])
		const extra = readdirSync(scratch).filter((f) => f.endsWith('.sql') && !sqlFiles.includes(f))
		if (extra.length > 0) {
			throw new Error(
				`Schema drift: drizzle-kit generate emitted ${extra.join(', ')}. Run \`bun run db:generate\` and commit the migration.`,
			)
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true })
	}

	// (c)
	const migrated = introspect(
		sqlFiles.map((f) => readFileSync(path.join(migrationsDir, f), 'utf8')).join('\n'),
	)
	const exported = introspect(
		drizzleKit(dataDir, ['export', '--sql', '--dialect=sqlite', '--schema=src/*schema.ts']),
	)
	const diffs: string[] = []
	for (const table of new Set([...Object.keys(migrated), ...Object.keys(exported)])) {
		if (JSON.stringify(migrated[table]) !== JSON.stringify(exported[table])) {
			diffs.push(`table "${table}" differs between the migrations and schema.ts`)
		}
	}
	if (diffs.length > 0) throw new Error(`Schema parity failed:\n- ${diffs.join('\n- ')}`)

	return { migrations: sqlFiles.length }
}

if (import.meta.main) {
	try {
		const flag = process.argv.indexOf('--data-dir')
		const dataDir = flag === -1 ? undefined : path.resolve(process.argv[flag + 1] ?? '')
		const { migrations } = runDrizzleMigrationChecks({ dataDir })
		console.log(`db:check passed (${migrations} migration(s), no drift, no data statements).`)
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error))
		process.exit(1)
	}
}
