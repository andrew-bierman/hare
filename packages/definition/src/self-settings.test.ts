import { describe, expect, it } from 'vitest'
import { approvalFor } from './approval'
import { parseDefinition, SELF_SETTINGS_DEFAULT } from './schema'
import {
	applySelfChanges,
	SELF_SETTINGS_READ_TOOL,
	SELF_SETTINGS_WRITE_TOOL,
	type SelfSettingsChange,
	selfReadable,
	selfRestorable,
} from './self-settings'

const def = (over: Record<string, unknown> = {}) =>
	parseDefinition({
		name: 'Tern',
		model: { id: '@cf/test/chat' },
		instructions: 'Be brief.',
		...over,
	})

const apply = (changes: SelfSettingsChange[], current = def()) => applySelfChanges(current, changes)

describe('tools.selfSettings', () => {
	it('is on for a definition that never chose, and stays off once turned off', () => {
		expect(SELF_SETTINGS_DEFAULT).toBe(true)
		expect(def().tools.selfSettings).toBe(true)
		expect(def({ tools: { selfSettings: false } }).tools.selfSettings).toBe(false)
	})

	it('always asks before a change, and hides both tools when off', () => {
		const mode = (toolName: string, on: boolean) =>
			approvalFor({ def: def({ tools: { selfSettings: on } }), toolName })
		expect(mode(SELF_SETTINGS_READ_TOOL, true)).toBe('always')
		expect(mode(SELF_SETTINGS_WRITE_TOOL, true)).toBe('ask')
		expect(mode(SELF_SETTINGS_READ_TOOL, false)).toBe('never')
		expect(mode(SELF_SETTINGS_WRITE_TOOL, false)).toBe('never')
	})
})

describe('applySelfChanges', () => {
	it('changes ordinary settings, resets one without a value, and reports what changed', () => {
		const current = def({ model: { id: '@cf/test/chat', sampling: { temperature: 0.2 } } })
		const result = apply(
			[
				{ path: 'instructions', value: 'Be thorough.' },
				{ path: 'model.id', value: '@cf/test/other' },
				{ path: 'model.sampling.temperature' },
			],
			current,
		)
		if (!result.ok) throw new Error(result.problem)
		expect([...result.changed].sort()).toEqual([
			'instructions',
			'model.id',
			'model.sampling.temperature',
		])
		expect(result.definition.model.sampling.temperature).toBeNull()
		expect(current.instructions).toBe('Be brief.')
	})

	it.each<[string, SelfSettingsChange]>([
		['its approvals', { path: 'tools.approval.browser', value: 'always' }],
		['its approvals through the group', { path: 'tools.approval', value: { browser: 'always' } }],
		[
			'its approvals through all tools',
			{ path: 'tools', value: { approval: { workspace: 'always' } } },
		],
		['a tool it does not have', { path: 'tools.codeExecution', value: true }],
		['background tools', { path: 'tools.async.enabled', value: true }],
		['MCP servers', { path: 'mcp.servers', value: [{ name: 'x', url: 'https://x.example.com' }] }],
		['a higher cap', { path: 'limits.dailyCapUsd', value: 100 }],
		['the cap mode', { path: 'limits.capMode', value: 'soft_events' }],
		['the event ceiling', { path: 'limits.eventHardCeilingUsd', value: 500 }],
		['sub-agents', { path: 'subAgents.maxConcurrent', value: 20 }],
		['schedules', { path: 'schedules.maxPerAgent', value: 50 }],
		['tracing', { path: 'tracing.endpoint', value: 'https://collector.example.com' }],
		['its step limit', { path: 'loop.maxSteps', value: 200 }],
		['a model no cap covers', { path: 'model.id', value: 'anthropic/claude-sonnet-5' }],
	])('refuses %s', (_what, change) => {
		expect(apply([change])).toMatchObject({ ok: false })
	})

	it('refuses the whole request when one of its changes is not allowed', () => {
		expect(
			apply([
				{ path: 'name', value: 'New' },
				{ path: 'limits.dailyCapUsd', value: 6 },
			]),
		).toMatchObject({ ok: false })
	})

	it('may turn tools off, itself included, and lower the cap', () => {
		expect(
			apply([
				{ path: 'tools.webSearch', value: false },
				{ path: 'tools.selfSettings', value: false },
				{ path: 'limits.dailyCapUsd', value: 1 },
			]),
		).toMatchObject({ ok: true })
		expect(
			apply([{ path: 'tools.selfSettings', value: true }], def({ tools: { selfSettings: false } })),
		).toMatchObject({ ok: false })
	})

	it('moves between models on the organization’s own key', () => {
		const own = def({ model: { id: 'openai/gpt-5' } })
		expect(apply([{ path: 'model.id', value: 'anthropic/claude-sonnet-5' }], own).ok).toBe(true)
	})

	it('names no setting that is not there', () => {
		for (const path of ['nope.deeper', '__proto__.x', 'constructor.prototype', 'model..id', 'made'])
			expect(apply([{ path, value: 1 }])).toMatchObject({ ok: false })
	})
})

it('restores a version without the settings the agent may not change', () => {
	const earlier = def({
		instructions: 'Old.',
		tools: { workspace: true, approval: { workspace: 'always' } },
		limits: { dailyCapUsd: 50 },
	})
	const result = selfRestorable(def(), earlier)
	if (!result.ok) throw new Error(result.problem)
	expect(result.changed).toEqual(['instructions'])
	expect([...result.kept].sort()).toEqual([
		'limits.dailyCapUsd',
		'tools.approval.workspace',
		'tools.workspace',
	])
})

it('hides what server and collector addresses may carry', () => {
	const text = JSON.stringify(
		selfReadable(
			def({
				mcp: { servers: [{ name: 'x', url: 'https://x.example.com/s3cret?key=s3cret' }] },
				tracing: { endpoint: 'https://u:s3cret@c.example.com/v1' },
			}),
		),
	)
	expect(text).toContain('x.example.com')
	expect(text).not.toContain('s3cret')
})
