#!/usr/bin/env bun
/**
 * Fails when a directory in Cloudflare's `agents/examples` is missing from `templates/upstream.json`.
 *
 * Usage:
 *   bun run scripts/check-template-coverage.ts
 *   bun run scripts/check-template-coverage.ts --examples /path/to/agents/examples
 *   CF_AGENTS_EXAMPLES=/path/to/agents/examples bun run scripts/check-template-coverage.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const UPSTREAM_PATH = path.join(ROOT, 'templates/upstream.json')
const GROUP_DIRS = new Set(['next', 'next/harnesses', 'next/tools'])

function parseExamplesDir(): { dir: string; explicit: boolean } {
	const flagIndex = process.argv.indexOf('--examples')
	const flagValue = flagIndex !== -1 ? process.argv[flagIndex + 1] : undefined
	if (flagValue) {
		return { dir: path.resolve(flagValue), explicit: true }
	}
	if (process.env.CF_AGENTS_EXAMPLES) {
		return { dir: path.resolve(process.env.CF_AGENTS_EXAMPLES), explicit: true }
	}
	return {
		dir: path.join(os.homedir(), '.cache/brainstorm/agents-src/examples'),
		explicit: false,
	}
}

function listExampleDirs(root: string, prefix = ''): string[] {
	const current = prefix ? path.join(root, prefix) : root
	const out: string[] = []
	for (const entry of readdirSync(current).sort()) {
		const full = path.join(current, entry)
		if (!statSync(full).isDirectory()) continue
		const rel = prefix ? `${prefix}/${entry}` : entry
		if (GROUP_DIRS.has(rel)) {
			out.push(...listExampleDirs(root, rel))
		} else {
			out.push(rel)
		}
	}
	return out
}

const { dir: examplesDir, explicit } = parseExamplesDir()
if (!existsSync(examplesDir)) {
	const msg = `Upstream examples dir not found: ${examplesDir}`
	if (explicit) {
		console.error(`FAIL: ${msg}`)
		process.exit(1)
	}
	console.log(`SKIP: ${msg} (pass --examples or set CF_AGENTS_EXAMPLES to check)`)
	process.exit(0)
}

const upstream = JSON.parse(readFileSync(UPSTREAM_PATH, 'utf8')) as {
	examples: Record<string, { kind: string; hare: string }>
}
const mapped = new Set(Object.keys(upstream.examples))
const found = listExampleDirs(examplesDir)
const missing = found.filter((name) => !mapped.has(name))

if (missing.length > 0) {
	console.error(`FAIL: ${missing.length} upstream example(s) missing from templates/upstream.json:`)
	for (const name of missing) {
		console.error(`  - ${name}`)
	}
	process.exit(1)
}

console.log(`OK: all ${found.length} upstream examples covered in templates/upstream.json`)
