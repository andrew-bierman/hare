import { describe, expect, it } from 'vitest'
import { getSystemTools, SYSTEM_TOOL_IDS } from '../index'
import { createMockContext } from './test-utils'

// Agents must never reach platform D1, KV or R2, or evaluate code in the platform isolate.
const FORBIDDEN_TOOL_ID = /^(sql_|kv_|r2_|code_|sandbox_)/

describe('system tools', () => {
	it('does not register platform storage, SQL or sandbox tools', () => {
		const ids = getSystemTools(createMockContext()).map((tool) => tool.id)

		expect(ids.length).toBeGreaterThan(0)
		expect(ids.filter((id) => FORBIDDEN_TOOL_ID.test(id))).toEqual([])
	})

	it('does not list platform storage, SQL or sandbox tool ids', () => {
		expect(SYSTEM_TOOL_IDS.filter((id) => FORBIDDEN_TOOL_ID.test(id))).toEqual([])
	})
})
