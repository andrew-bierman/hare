import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SUBREQUEST_LIMIT } from '../packages/kit/src/subrequest-budget'

describe('hare-agents subrequest limit', () => {
	it('gives a turn the budget the Worker is allowed to spend', () => {
		const path = new URL('../apps/agents/wrangler.jsonc', import.meta.url)
		const { config } = ts.parseConfigFileTextToJson(path.pathname, readFileSync(path, 'utf8')) as {
			config: { limits: { subrequests: number }; vars: Record<string, string> }
		}
		expect(Number(config.vars['HARE_SUBREQUEST_LIMIT'])).toBe(config.limits.subrequests)
		expect(config.limits.subrequests).toBe(DEFAULT_SUBREQUEST_LIMIT)
	})
})
