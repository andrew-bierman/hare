// A package without a `test` script makes `bun run test <path>` inside it run the shell's own `test`
// command, which exits 0 having tested nothing. Each one needs a script that fails and says where to run.
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
const packages = ['apps', 'packages'].flatMap((dir) =>
	readdirSync(join(root, dir), { withFileTypes: true })
		.filter((entry) => readdirSync(join(root, dir, entry.name)).includes('package.json'))
		.map((entry) => `${dir}/${entry.name}`),
)

describe('running tests from inside a package', () => {
	it.each(packages)('fails in %s and names the command to use', (name) => {
		expect(() =>
			execFileSync('bun', ['run', 'test', 'test/some.test.ts'], {
				cwd: join(root, name),
				stdio: 'pipe',
			}),
		).toThrow(`from the repository root: bun run test ${name}`)
	})
})
