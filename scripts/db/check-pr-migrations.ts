// db:check:pr: PR guardrails for packages/data/migrations.
//   1. Immutability: existing *.sql and meta/*_snapshot.json on the base branch cannot be modified, renamed, or deleted.
//   2. Incremental apply: base migrations apply cleanly to a fresh local D1, then PR migrations apply on top with zero pending.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '../..')

const IMMUTABLE_MIGRATION_PATTERNS = [
	/^packages\/data\/migrations\/[^/]+\.sql$/,
	/^packages\/data\/migrations\/meta\/[^/]+_snapshot\.json$/,
]

function isImmutableMigrationFile(relPath: string): boolean {
	return IMMUTABLE_MIGRATION_PATTERNS.some((pattern) => pattern.test(relPath))
}

/** Avoid OS tmpdir (RAM on dev machines). */
function scratchRoot(): string {
	const dir = process.env.TMPDIR?.trim() || path.join(os.homedir(), '.cache', 'hare', 'tmp')
	mkdirSync(dir, { recursive: true })
	return dir
}

function runOrThrow(cmd: string, args: string[], cwd: string, input?: string): string {
	const res = spawnSync(cmd, args, {
		cwd,
		encoding: 'utf8',
		input,
		env: {
			...process.env,
			CI: 'true',
			TMPDIR: scratchRoot(),
			WRANGLER_SEND_METRICS: 'false',
		},
	})
	if (res.status !== 0) {
		const errDetail = res.error ? `${res.error.message}\n` : ''
		throw new Error(
			`${path.basename(cmd)} ${args.join(' ')} failed (exit ${res.status}):\n${errDetail}${[res.stdout, res.stderr].join('\n').trim()}`,
		)
	}
	return res.stdout
}

function gitBytes(args: string[], cwd: string): Buffer {
	const res = spawnSync('git', args, { cwd })
	if (res.status !== 0) {
		throw new Error(`git ${args.join(' ')} failed:\n${res.stderr.toString('utf8').trim()}`)
	}
	return res.stdout
}

export function findMigrationImmutabilityViolations(baseRef: string, root = repoRoot): string[] {
	const raw = runOrThrow(
		'git',
		['diff', '--name-status', '-M', '-z', `${baseRef}...HEAD`, '--', 'packages/data/migrations'],
		root,
	)
	if (!raw) return []

	const tokens = raw.split('\0').filter((t) => t.length > 0)
	const violations: string[] = []
	let i = 0
	while (i < tokens.length) {
		const status = tokens[i] ?? ''
		i += 1
		if (status.startsWith('R') || status.startsWith('C')) {
			const oldPath = tokens[i] ?? ''
			const newPath = tokens[i + 1] ?? ''
			i += 2
			if (status.startsWith('R') && isImmutableMigrationFile(oldPath)) {
				violations.push(
					`${oldPath} -> ${newPath} (${status}): existing migrations and snapshots on ${baseRef} cannot be renamed.`,
				)
			}
			continue
		}
		const filePath = tokens[i] ?? ''
		i += 1
		if (status !== 'A' && isImmutableMigrationFile(filePath)) {
			const action = status === 'D' ? 'deleted' : 'modified'
			violations.push(
				`${filePath} (${status}): existing migrations and snapshots on ${baseRef} cannot be ${action}.`,
			)
		}
	}
	return violations
}

function materializeRefDataFiles(baseRef: string, destRoot: string, root: string): number {
	const listRaw = runOrThrow(
		'git',
		[
			'ls-tree',
			'-r',
			'-z',
			'--name-only',
			baseRef,
			'--',
			'packages/data/migrations',
			'packages/data/wrangler.jsonc',
		],
		root,
	)
	const files = listRaw.split('\0').filter((f) => f.length > 0)
	let sqlCount = 0
	for (const relPath of files) {
		const outPath = path.join(destRoot, relPath)
		mkdirSync(path.dirname(outPath), { recursive: true })
		writeFileSync(outPath, gitBytes(['show', `${baseRef}:${relPath}`], root))
		if (relPath.endsWith('.sql')) sqlCount += 1
	}
	return sqlCount
}

export function runIncrementalApplyCheck(baseRef: string, root = repoRoot): void {
	const dataPkgDir = path.join(repoRoot, 'packages', 'data')
	const wranglerArgs = (subArgs: string[]) => ['run', '--cwd', dataPkgDir, 'wrangler', ...subArgs]
	const scratch = mkdtempSync(path.join(scratchRoot(), 'pr-migrations-'))
	const persistDir = path.join(scratch, 'd1-state')
	const stageDir = path.join(scratch, 'stage')
	const configPath = path.join(stageDir, 'packages', 'data', 'wrangler.jsonc')

	try {
		const baseSqlCount = materializeRefDataFiles(baseRef, stageDir, root)
		if (baseSqlCount > 0) {
			runOrThrow(
				'bun',
				wranglerArgs([
					'd1',
					'migrations',
					'apply',
					'hare-db',
					'--local',
					'--config',
					configPath,
					'--persist-to',
					persistDir,
				]),
				stageDir,
				'y\n',
			)
		}

		const stageDataDir = path.join(stageDir, 'packages', 'data')
		mkdirSync(stageDataDir, { recursive: true })
		rmSync(path.join(stageDataDir, 'migrations'), { recursive: true, force: true })
		cpSync(
			path.join(root, 'packages', 'data', 'migrations'),
			path.join(stageDataDir, 'migrations'),
			{
				recursive: true,
			},
		)
		writeFileSync(configPath, readFileSync(path.join(root, 'packages', 'data', 'wrangler.jsonc')))

		runOrThrow(
			'bun',
			wranglerArgs([
				'd1',
				'migrations',
				'apply',
				'hare-db',
				'--local',
				'--config',
				configPath,
				'--persist-to',
				persistDir,
			]),
			stageDir,
			'y\n',
		)
		const listOut = runOrThrow(
			'bun',
			wranglerArgs([
				'd1',
				'migrations',
				'list',
				'hare-db',
				'--local',
				'--config',
				configPath,
				'--persist-to',
				persistDir,
			]),
			stageDir,
		)
		if (!listOut.includes('No migrations to apply')) {
			throw new Error(`Expected zero pending migrations after incremental apply, got:\n${listOut}`)
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true })
	}
}

export function runPrMigrationChecks(baseRef: string, root = repoRoot): void {
	const violations = findMigrationImmutabilityViolations(baseRef, root)
	if (violations.length > 0) {
		throw new Error(`Migration immutability check failed:\n- ${violations.join('\n- ')}`)
	}
	runIncrementalApplyCheck(baseRef, root)
}

if (import.meta.main) {
	try {
		const flag = process.argv.indexOf('--base-ref')
		const argRef = flag === -1 ? undefined : process.argv[flag + 1]
		const baseRef = argRef || `origin/${process.env.GITHUB_BASE_REF || 'main'}`
		runPrMigrationChecks(baseRef)
		console.log(`db:check:pr passed against ${baseRef} (immutable + incremental D1 apply clean).`)
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error))
		process.exit(1)
	}
}
