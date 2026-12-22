import { describe, expect, it } from 'vitest'
import {
	checkE2eHygiene,
	checkHardcodedModelIds,
	checkImportBoundaries,
	checkNoTmp,
	checkRawApiFetch,
	checkServerFnAndImports,
	checkTodoIssueRefs,
	findOversizedFiles,
	SERVER_FN_ALLOWLIST,
	SERVER_IMPORT_ALLOWLIST,
} from './check-conventions'

describe('check-conventions rules', () => {
	it('keeps SERVER_FN_ALLOWLIST empty and SERVER_IMPORT_ALLOWLIST minimal', () => {
		expect(SERVER_FN_ALLOWLIST.size).toBe(0)
		expect([...SERVER_IMPORT_ALLOWLIST]).toEqual([
			'apps/hare-web/src/routes/api/v1/$.ts',
			'apps/hare-web/src/routes/mcp.ts',
			'apps/hare-web/src/routes/[.]well-known/oauth-protected-resource.ts',
			'apps/hare-web/src/routes/[.]well-known/oauth-protected-resource/mcp.ts',
		])
	})

	it('flags createServerFn and runtime *.server imports outside allowlists', () => {
		const hits = checkServerFnAndImports([
			{
				rel: 'apps/hare-web/src/lib/new-thing.ts',
				source: "import { foo } from './foo.server'\nexport const fn = createServerFn()",
			},
			{
				rel: 'apps/hare-web/src/components/card.tsx',
				source: "import type { LandingData } from '@/lib/landing.server'",
			},
		])
		expect(hits).toHaveLength(2)
		expect(hits[0]).toContain('createServerFn')
		expect(hits[1]).toContain('foo.server')
	})

	it('flags hardcoded model id literals outside the catalog module', () => {
		const hits = checkHardcodedModelIds([
			{
				rel: 'packages/templates/src/example/template.ts',
				source:
					"const id = '@cf/meta/llama-4-scout-17b-16e-instruct'\nconst t = id as `@cf/${string}`",
			},
			{
				rel: 'packages/kit/src/catalog.ts',
				source: "export const SEED = '@cf/google/gemma-4-26b-a4b-it'",
			},
		])
		expect(hits).toHaveLength(1)
		expect(hits[0]).toContain('template.ts:1')
	})

	it('flags FSD, package, and cross-app import boundary violations', () => {
		const hits = checkImportBoundaries([
			{ rel: 'apps/hare-web/src/lib/a.ts', source: "import { X } from '@/components/x'" },
			{ rel: 'apps/hare-web/src/components/ui/b.tsx', source: "import { y } from '@/lib/api'" },
			{ rel: 'packages/kit/src/c.ts', source: "import { z } from '../../apps/hare-web/src/z'" },
			{ rel: 'apps/hare-web/src/d.ts', source: "import { w } from '../../apps/hare-agents/src/w'" },
			{ rel: 'apps/hare-web/src/components/ui/ok.tsx', source: "import { cn } from '@/lib/utils'" },
		])
		expect(hits).toHaveLength(4)
	})

	it('flags raw fetch("/api/...") outside api-client and version check', () => {
		const hits = checkRawApiFetch([
			{ rel: 'apps/hare-web/src/components/a.tsx', source: "fetch('/api/v1/orgs')" },
			{ rel: 'apps/hare-web/src/lib/api-client.ts', source: "fetch('/api/v1/orgs')" },
			{ rel: 'apps/hare-web/src/lib/app-version-client.ts', source: "fetch('/api/version')" },
		])
		expect(hits).toHaveLength(1)
		expect(hits[0]).toContain('a.tsx:1')
	})

	it('flags waitForTimeout, .only, and .skip without reason in e2e files', () => {
		const hits = checkE2eHygiene([
			{
				rel: 'apps/hare-web/e2e/sample.e2e.ts',
				source:
					"await page.waitForTimeout(100)\ntest.only('x', () => {})\ntest.skip(true)\ntest.skip('needs fixture')",
			},
		])
		expect(hits).toHaveLength(3)
	})

	it('flags /tmp and os.tmpdir() in scripts and apps', () => {
		const hits = checkNoTmp([
			{ rel: 'scripts/bad.ts', source: "const p = '/tmp/out.txt'\nconst d = os.tmpdir()" },
			{ rel: 'scripts/db/check-drizzle-migrations.ts', source: "const ok = !p.startsWith('/tmp')" },
		])
		expect(hits).toHaveLength(2)
	})

	it('flags TODO/FIXME/HACK without an issue reference', () => {
		const hits = checkTodoIssueRefs([
			{ rel: 'packages/kit/src/a.ts', source: '// TODO fix later\n// TODO (#123) tracked' },
		])
		expect(hits).toHaveLength(1)
		expect(hits[0]).toContain('a.ts:1')
	})

	it('reports non-generated files above the line limit', () => {
		const warnings = findOversizedFiles(
			[
				{ rel: 'apps/hare-web/src/big.ts', source: 'x\n'.repeat(505) },
				{ rel: 'apps/hare-web/src/small.ts', source: 'x\n'.repeat(10) },
			],
			500,
		)
		expect(warnings).toEqual([{ rel: 'apps/hare-web/src/big.ts', lines: 506 }])
	})
})

describe('browser-safe kit imports', () => {
	it('flags the full @hare/kit in templates and components, allows the browser entry and types', () => {
		const hits = checkImportBoundaries([
			{ rel: 'packages/templates/src/a/template.ts', source: "import { X } from '@hare/kit'\n" },
			{ rel: 'apps/hare-web/src/components/a.tsx', source: "import { X } from '@hare/kit'\n" },
			{
				rel: 'packages/templates/src/b/template.ts',
				source: "import { X } from '@hare/kit/browser'\n",
			},
			{
				rel: 'packages/templates/src/c/template.ts',
				source: "import type { X } from '@hare/kit'\n",
			},
			{ rel: 'packages/data/src/ledger.ts', source: "import { X } from '@hare/kit'\n" },
		])
		expect(hits).toHaveLength(2)
		expect(hits[0]).toContain("'@hare/kit/browser'")
	})
})

describe('e2e skip reasons', () => {
	it('accepts a reason anywhere in the call and flags a bare skip', () => {
		const hits = checkE2eHygiene([
			{
				rel: 'apps/hare-web/e2e/a.e2e.ts',
				source:
					"test.skip(({ isMobile }) => isMobile, 'desktop only')\ntest.skip('later', async () => {})\ntest.skip()\n",
			},
		])
		expect(hits).toHaveLength(1)
		expect(hits[0]).toContain('a.e2e.ts:3')
	})
})
