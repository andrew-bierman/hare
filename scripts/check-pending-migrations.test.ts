// Exercises the deploy gate in scripts/check-pending-migrations.sh with a fake `wrangler` on PATH.
import { spawnSync } from 'node:child_process'
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '..')
const tempDirs: string[] = []

function scratchRoot(): string {
	const fromEnv = process.env.TMPDIR?.trim()
	if (fromEnv && !path.resolve(fromEnv).startsWith('/tmp')) return fromEnv
	return path.join(repoRoot, '.cache', 'tmp')
}

function tempDir(): string {
	const base = scratchRoot()
	mkdirSync(base, { recursive: true })
	const dir = mkdtempSync(path.join(base, 'check-pending-migrations-'))
	tempDirs.push(dir)
	return dir
}

const realBun = (() => {
	const res = spawnSync('bash', ['-c', 'command -v bun'], { encoding: 'utf8' })
	if (res.status !== 0) throw new Error(`could not find bun: ${res.stderr}`)
	return res.stdout.trim()
})()

type ListMode = 'clean' | 'pending' | 'pending-then-clean' | 'error'

interface GateOptions {
	list?: ListMode
	applyStatus?: number
	applyMessage?: string
	dbCheckStatus?: number
	env?: Record<string, string | undefined>
}

interface GateResult {
	status: number
	output: string
	log: string[]
	wranglerCalls: string[]
	bunCalls: string[]
}

function runGate(options: GateOptions = {}): GateResult {
	const dir = tempDir()
	const binDir = path.join(dir, 'bin')
	mkdirSync(binDir)
	const logPath = path.join(dir, 'calls.log')
	const appliedPath = path.join(dir, 'applied')

	const fakeWrangler = `#!/usr/bin/env bash
set -euo pipefail
printf 'wrangler:%s\\n' "$*" >> "$FAKE_TEST_LOG"
args="$*"
case "$args" in
	*"d1 migrations list"*)
		mode="\${FAKE_WRANGLER_MODE:-clean}"
		if [ "$mode" = "clean" ]; then
			echo "No migrations to apply"
		elif [ "$mode" = "error" ]; then
			echo "simulated list failure: D1 unavailable" >&2
			exit 1
		elif [ "$mode" = "pending-then-clean" ]; then
			if [ -f "$FAKE_WRANGLER_APPLIED" ]; then
				echo "No migrations to apply"
			else
				echo "Migrations to be applied:"
				echo "  0010_true_roxanne_simpson.sql"
			fi
		else
			echo "Migrations to be applied:"
			echo "  0010_true_roxanne_simpson.sql"
		fi
		;;
	*"d1 time-travel info"*)
		echo '{"bookmark":"aaaa1111-bbbb2222-cccc3333-dddd4444eeee5555ffff666677778888"}'
		;;
	*"d1 migrations apply"*)
		if [ "\${FAKE_APPLY_STATUS:-0}" != "0" ]; then
			echo "\${FAKE_APPLY_MESSAGE:-simulated apply failure}" >&2
			exit "\${FAKE_APPLY_STATUS:-1}"
		fi
		touch "$FAKE_WRANGLER_APPLIED"
		echo "Applied migrations"
		;;
	*)
		echo "fake wrangler: unexpected arguments: $args" >&2
		exit 2
		;;
esac
`

	const safeRealBun = realBun.replace(/'/g, `'\\''`)
	const fakeBun = `#!/usr/bin/env bash
set -euo pipefail
printf 'bun:%s\\n' "$*" >> "$FAKE_TEST_LOG"
if [[ "$*" == *"check-drizzle-migrations.ts"* ]]; then
	if [ "\${FAKE_DB_CHECK_STATUS:-0}" != "0" ]; then
		echo "simulated db:check failure" >&2
		exit "\${FAKE_DB_CHECK_STATUS}"
	fi
	echo "db:check passed (fake)"
	exit 0
fi
# Bun resolves workspace node_modules/.bin before PATH, so route bun run ... wrangler ... to the fake on PATH.
if [ "\${1:-}" = "run" ] && [[ " $* " == *" wrangler "* ]]; then
	while [ "$#" -gt 0 ] && [ "$1" != "wrangler" ]; do
		if [ "$1" = "--cwd" ]; then shift 2; else shift; fi
	done
	shift
	exec wrangler "$@"
fi
exec '${safeRealBun}' "$@"
`

	writeFileSync(path.join(binDir, 'wrangler'), fakeWrangler)
	writeFileSync(path.join(binDir, 'bun'), fakeBun)
	chmodSync(path.join(binDir, 'wrangler'), 0o755)
	chmodSync(path.join(binDir, 'bun'), 0o755)

	const env: Record<string, string | undefined> = { ...process.env }
	delete env.WORKERS_CI
	delete env.HARE_ALLOW_MANUAL_PROD_D1_MIGRATION
	delete env.CLOUDFLARE_API_TOKEN
	delete env.CLOUDFLARE_ACCOUNT_ID
	Object.assign(env, {
		PATH: `${binDir}:${process.env.PATH ?? ''}`,
		FAKE_TEST_LOG: logPath,
		FAKE_WRANGLER_MODE: options.list ?? 'pending',
		FAKE_WRANGLER_APPLIED: appliedPath,
		FAKE_APPLY_STATUS: String(options.applyStatus ?? 0),
		FAKE_APPLY_MESSAGE: options.applyMessage ?? 'simulated apply failure',
		FAKE_DB_CHECK_STATUS: String(options.dbCheckStatus ?? 0),
	})
	for (const [key, value] of Object.entries(options.env ?? {})) {
		if (value === undefined) delete env[key]
		else env[key] = value
	}

	const res = spawnSync('bash', ['scripts/check-pending-migrations.sh'], {
		cwd: repoRoot,
		encoding: 'utf8',
		env,
		timeout: 45_000,
	})
	if (!existsSync(logPath)) {
		throw new Error(
			`fake gate produced no log: status=${res.status} error=${String(res.error)} out=${res.stdout} err=${res.stderr} path=${env.PATH} files=${readdirSync(binDir).join(',')}`,
		)
	}
	const log = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean)
	const wranglerCalls = log
		.filter((line) => line.startsWith('wrangler:'))
		.map((line) => line.slice('wrangler:'.length))
	const bunCalls = log
		.filter((line) => line.startsWith('bun:'))
		.map((line) => line.slice('bun:'.length))
	return {
		status: res.status ?? -1,
		output: `${res.stdout}${res.stderr}`,
		log,
		wranglerCalls,
		bunCalls,
	}
}

const buildEnv = {
	WORKERS_CI: '1',
	CLOUDFLARE_API_TOKEN: 'fake-token',
	CLOUDFLARE_ACCOUNT_ID: 'fake-account',
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('check-pending-migrations.sh deploy gate', () => {
	it('exits 0 without applying when there are no pending migrations', () => {
		const res = runGate({ list: 'clean' })

		expect(res.status).toBe(0)
		expect(res.wranglerCalls).toHaveLength(1)
		expect(res.wranglerCalls[0]).toMatch(/d1 migrations list hare-db --remote/)
		expect(res.wranglerCalls.some((call) => call.includes('migrations apply'))).toBe(false)
		expect(res.bunCalls.some((call) => call.includes('check-drizzle-migrations.ts'))).toBe(false)
	})

	it('checks, applies, and relists clean when migrations are pending in a Cloudflare build', () => {
		const res = runGate({ list: 'pending-then-clean', env: buildEnv })

		expect(res.status).toBe(0)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 migrations list'))).toHaveLength(2)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 migrations apply'))).toHaveLength(1)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 time-travel info'))).toHaveLength(1)
		expect(res.wranglerCalls[0]).toMatch(
			/d1 migrations list hare-db --remote --config wrangler\.jsonc/,
		)
		expect(
			res.wranglerCalls.some((call) => /d1 migrations apply hare-db --remote/.test(call)),
		).toBe(true)

		const checkIdx = res.log.findIndex(
			(line) => line.startsWith('bun:') && line.includes('check-drizzle-migrations.ts'),
		)
		const recoveryIdx = res.log.findIndex(
			(line) => line.startsWith('wrangler:') && line.includes('d1 time-travel info'),
		)
		const applyIdx = res.log.findIndex(
			(line) => line.startsWith('wrangler:') && line.includes('d1 migrations apply'),
		)
		expect(checkIdx).toBeGreaterThanOrEqual(0)
		expect(recoveryIdx).toBeGreaterThanOrEqual(0)
		expect(applyIdx).toBeGreaterThan(checkIdx)
		expect(applyIdx).toBeGreaterThan(recoveryIdx)
		const lastListIdx = res.log.findLastIndex(
			(line) => line.startsWith('wrangler:') && line.includes('d1 migrations list'),
		)
		expect(lastListIdx).toBeGreaterThan(applyIdx)
	})

	it('fails nonzero and surfaces the apply error when applying migrations fails', () => {
		const res = runGate({
			list: 'pending-then-clean',
			applyStatus: 1,
			applyMessage: 'simulated apply failure: 403 Forbidden from D1 API',
			env: buildEnv,
		})

		expect(res.status).not.toBe(0)
		expect(res.output).toContain('simulated apply failure: 403 Forbidden from D1 API')
		expect(res.output).toMatch(/Workers Builds API token/i)
		expect(res.output).toMatch(/D1 edit permission/i)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 migrations apply'))).toHaveLength(1)
	})

	it('refuses pending migrations outside a Cloudflare build without break-glass before applying', () => {
		const res = runGate({
			list: 'pending',
			env: {
				CLOUDFLARE_API_TOKEN: 'fake-token',
				CLOUDFLARE_ACCOUNT_ID: 'fake-account',
			},
		})

		expect(res.status).not.toBe(0)
		expect(res.wranglerCalls.some((call) => call.includes('migrations apply'))).toBe(false)
		expect(res.bunCalls.some((call) => call.includes('check-drizzle-migrations.ts'))).toBe(false)
		expect(res.output).toMatch(/WORKERS_CI|break-glass|HARE_ALLOW_MANUAL_PROD_D1_MIGRATION/i)
	})

	it('allows a manual break-glass run when HARE_ALLOW_MANUAL_PROD_D1_MIGRATION=1', () => {
		const res = runGate({
			list: 'pending-then-clean',
			env: {
				HARE_ALLOW_MANUAL_PROD_D1_MIGRATION: '1',
				CLOUDFLARE_API_TOKEN: 'fake-token',
				CLOUDFLARE_ACCOUNT_ID: 'fake-account',
			},
		})

		expect(res.status).toBe(0)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 migrations apply'))).toHaveLength(1)
	})

	it('fails closed when Cloudflare credentials are missing', () => {
		const res = runGate({
			list: 'pending',
			env: { WORKERS_CI: '1', CLOUDFLARE_API_TOKEN: undefined },
		})

		expect(res.status).not.toBe(0)
		expect(res.output).toMatch(/CLOUDFLARE_API_TOKEN/)
		expect(res.wranglerCalls.some((call) => call.includes('migrations apply'))).toBe(false)
	})

	it('fails closed when migrations remain pending after apply', () => {
		const res = runGate({ list: 'pending', env: buildEnv })

		expect(res.status).not.toBe(0)
		expect(res.output).toMatch(/still has pending migrations/i)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 migrations apply'))).toHaveLength(1)
		expect(res.wranglerCalls.filter((call) => call.includes('d1 migrations list'))).toHaveLength(2)
	})

	it('fails closed before applying when db:check fails', () => {
		const res = runGate({ list: 'pending', dbCheckStatus: 1, env: buildEnv })

		expect(res.status).not.toBe(0)
		expect(res.output).toMatch(/db:check failed/i)
		expect(res.wranglerCalls.some((call) => call.includes('migrations apply'))).toBe(false)
	})
})
