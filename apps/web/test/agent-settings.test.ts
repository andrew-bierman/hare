import {
	AgentDefinitionV1,
	type AgentDefinition,
	BROWSER_ENGINE_HINT,
	BROWSER_ENGINE_LABELS,
	BROWSER_ENGINES,
	type BrowserEngine,
	type McpTransportType,
	MCP_TRANSPORT_TYPES,
	ModelProviderOptions,
	modelProviderOf,
	parseDefinition,
	TOOL_APPROVAL_GROUPS,
} from '@hare/definition'
import { FormApi } from '@tanstack/react-form'
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AddMcpServer, McpTransportSelectView } from '../src/components/agent-settings/mcp-section'
import {
	ProviderOptionsFieldView,
	StopSequencesFieldView,
} from '../src/components/agent-settings/sampling-fields'
import { BrowserEngineField } from '../src/components/browser-engine-field'
import { SwitchFieldView } from '../src/components/settings-fields'
import { AdvancedGroup } from '../src/components/settings-groups'
import { Select, SelectItem } from '../src/components/ui/select'
import { LOOP_FIELDS, MEDIA_EVICTION_FIELD } from '../src/lib/agent-loop-settings'
import {
	ANTHROPIC_THINKING_BUDGET_MAX,
	ANTHROPIC_THINKING_BUDGET_MIN,
	blurStopSequenceEntry,
	GOOGLE_THINKING_BUDGET_MAX,
	GOOGLE_THINKING_BUDGET_MIN,
	MAX_STOP_SEQUENCES,
	MAX_STOP_SEQUENCE_CHARS,
	normalizeStopSequences,
	OPENAI_TEXT_VERBOSITY_LEVELS,
	PROVIDER_OPTIONS_FIELD_NAME,
	PROVIDER_OPTIONS_HINT,
	providerOptionsFieldErrors,
	providerOptionsVendor,
	STOP_SEQUENCES_FIELD_NAME,
	STOP_SEQUENCES_HINT,
	stopSequenceProblem,
	stopSequencesFieldErrors,
} from '../src/lib/agent-sampling'
import { TOOL_GROUPS } from '../src/lib/agent-tools'
import {
	MCP_CONNECT_TIMEOUT_FIELD,
	MCP_TRANSPORT_HINT,
	MCP_TRANSPORT_OPTIONS,
	mcpServerFieldPath,
	newMcpServer,
} from '../src/lib/mcp-section'
import {
	ADVANCED_GROUPS,
	type AdvancedGroupId,
	customizedCount,
	locateProblems,
	SETTINGS_TABS,
} from '../src/lib/settings-groups'
import { validateAgentDefinition } from '../src/lib/agent-settings-validation'
import { scaledNumberInput } from '../src/lib/settings-number'

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
}

const base = parseDefinition(minimal)
const withLoop = (loop: Partial<Pick<AgentDefinition['loop'], 'maxSteps' | 'stallTimeoutMs'>>) => ({
	...base,
	loop: { ...base.loop, ...loop },
})

const withSession = (session: Partial<Pick<AgentDefinition['session'], 'mediaEviction'>>) => ({
	...base,
	session: { ...base.session, ...session },
})

const withStopSequences = (stopSequences: string[]) => ({
	...base,
	model: { ...base.model, sampling: { ...base.model.sampling, stopSequences } },
})

const emptyProviderOptions = ModelProviderOptions.parse({})

const withProviderOptions = (
	providerOptions: AgentDefinition['model']['providerOptions'],
	modelId?: string,
) => ({
	...base,
	model: {
		...base.model,
		...(modelId ? { id: modelId as AgentDefinition['model']['id'] } : {}),
		providerOptions,
	},
})

const fieldError = (value: AgentDefinition, name: string) =>
	validateAgentDefinition({ value })?.fields[name]

const withMcpServers = (servers: AgentDefinition['mcp']['servers']) => ({
	...base,
	mcp: { ...base.mcp, servers },
})

describe('agent settings loop fields', () => {
	it('shows both Conversation fields with the new ranges, units, and defaults', () => {
		expect(LOOP_FIELDS.maxSteps).toMatchObject({
			label: 'Steps per turn',
			hint: 'Model calls and tool rounds, 1–200.',
			min: 1,
			max: 200,
		})

		expect(LOOP_FIELDS.stallTimeoutMs).toMatchObject({
			label: 'Stall timeout (seconds)',
			hint: 'A reply that goes silent for 10–1800 seconds is cut off and retried.',
			min: 10_000,
			max: 1_800_000,
			scale: 1000,
		})

		const defaults = parseDefinition(minimal)
		expect(defaults.loop.maxSteps).toBeUndefined()
		expect(defaults.loop.stallTimeoutMs).toBe(180_000)
	})

	it('passes scaled min/max/step to the number inputs', () => {
		expect(scaledNumberInput(LOOP_FIELDS.maxSteps)).toEqual({ min: 1, max: 200, step: 1 })
		expect(scaledNumberInput(LOOP_FIELDS.stallTimeoutMs)).toEqual({
			min: 10,
			max: 1800,
			step: 5,
		})
	})

	it('accepts steps and stall timeouts above the old 25-step and 300-second limits', () => {
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 26 }) })).toBeUndefined()
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 150 }) })).toBeUndefined()
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 200 }) })).toBeUndefined()

		expect(
			validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 301_000 }) }),
		).toBeUndefined()
		expect(
			validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 600_000 }) }),
		).toBeUndefined()
		expect(
			validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 1_800_000 }) }),
		).toBeUndefined()
	})

	it('accepts the new lower bounds', () => {
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 1 }) })).toBeUndefined()
		expect(validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 10_000 }) })).toBeUndefined()
	})

	it('rejects steps outside 1–200 with the schema message', () => {
		for (const maxSteps of [0, 201]) {
			const error = fieldError(withLoop({ maxSteps }), 'loop.maxSteps')
			expect(error).toBeDefined()
			const schemaIssue = AgentDefinitionV1.safeParse(withLoop({ maxSteps })).error?.issues[0]
			expect(error).toBe(schemaIssue?.message)
		}
		expect(fieldError(withLoop({ maxSteps: 0 }), 'loop.maxSteps')).toContain('>=1')
		expect(fieldError(withLoop({ maxSteps: 201 }), 'loop.maxSteps')).toContain('<=200')
	})

	it('rejects stall timeouts outside 10_000–1_800_000 ms with the schema message', () => {
		for (const stallTimeoutMs of [9_999, 1_800_001]) {
			const error = fieldError(withLoop({ stallTimeoutMs }), 'loop.stallTimeoutMs')
			expect(error).toBeDefined()
			const schemaIssue = AgentDefinitionV1.safeParse(withLoop({ stallTimeoutMs })).error?.issues[0]
			expect(error).toBe(schemaIssue?.message)
		}
		expect(fieldError(withLoop({ stallTimeoutMs: 9_999 }), 'loop.stallTimeoutMs')).toContain(
			'>=10000',
		)
		expect(fieldError(withLoop({ stallTimeoutMs: 1_800_001 }), 'loop.stallTimeoutMs')).toContain(
			'<=1800000',
		)
	})
})

describe('agent settings MCP connect timeout field', () => {
	it('matches the schema bounds, default, and settings-spec seconds display', () => {
		const defaults = parseDefinition(minimal)
		expect(defaults.mcp.connectTimeoutMs).toBe(5_000)
		expect(MCP_CONNECT_TIMEOUT_FIELD).toMatchObject({
			label: 'Connect timeout (seconds)',
			min: 0,
			max: 15_000,
			step: 1_000,
			scale: 1_000,
		})
		expect(MCP_CONNECT_TIMEOUT_FIELD.hint).toContain('0–15 seconds (0–15,000 ms)')
		expect(scaledNumberInput(MCP_CONNECT_TIMEOUT_FIELD)).toEqual({ min: 0, max: 15, step: 1 })
	})

	it('accepts 0–15,000 ms and rejects values outside the schema bounds', () => {
		const withConnectTimeout = (connectTimeoutMs: number) => ({
			...base,
			mcp: { ...base.mcp, connectTimeoutMs },
		})
		for (const connectTimeoutMs of [0, 5_000, 15_000]) {
			expect(
				validateAgentDefinition({ value: withConnectTimeout(connectTimeoutMs) }),
			).toBeUndefined()
		}
		for (const connectTimeoutMs of [-1, 15_001, 500.5]) {
			expect(fieldError(withConnectTimeout(connectTimeoutMs), 'mcp.connectTimeoutMs')).toBeDefined()
		}
	})
})

describe('agent settings media eviction field', () => {
	it('matches the schema path, default, label, and hint', () => {
		const defaults = parseDefinition(minimal)
		expect(MEDIA_EVICTION_FIELD).toMatchObject({
			name: 'session.mediaEviction',
			label: 'Media eviction',
			hint: 'Aged media leaves the conversation and is kept as a workspace file. Off keeps it in the conversation.',
			defaultValue: defaults.session.mediaEviction,
		})
		expect(defaults.session.mediaEviction).toBe(true)
	})

	it('accepts the default and explicit false, and rejects a non-boolean with the schema message', () => {
		expect(validateAgentDefinition({ value: base })).toBeUndefined()
		expect(
			validateAgentDefinition({ value: withSession({ mediaEviction: false }) }),
		).toBeUndefined()

		const invalid = withSession({ mediaEviction: 'yes' as unknown as boolean })
		const error = fieldError(invalid, 'session.mediaEviction')
		expect(error).toBeDefined()
		expect(error).toBe(AgentDefinitionV1.safeParse(invalid).error?.issues[0]?.message)
	})

	it('renders the media eviction switch with label, helper text, and checked state', () => {
		const on = renderToStaticMarkup(
			createElement(SwitchFieldView, {
				id: 'session-media-eviction',
				label: MEDIA_EVICTION_FIELD.label,
				hint: MEDIA_EVICTION_FIELD.hint,
				checked: MEDIA_EVICTION_FIELD.defaultValue,
			}),
		)
		expect(on).toContain('Media eviction')
		expect(on).toContain(MEDIA_EVICTION_FIELD.hint)
		expect(on).toContain('for="session-media-eviction"')
		expect(on).toContain('role="switch"')
		expect(on).toContain('aria-checked="true"')

		const off = renderToStaticMarkup(
			createElement(SwitchFieldView, {
				id: 'session-media-eviction',
				label: MEDIA_EVICTION_FIELD.label,
				hint: MEDIA_EVICTION_FIELD.hint,
				checked: false,
			}),
		)
		expect(off).toContain('aria-checked="false"')
	})

	it('renders validation errors on the media eviction switch', () => {
		const html = renderToStaticMarkup(
			createElement(SwitchFieldView, {
				id: 'session-media-eviction',
				label: MEDIA_EVICTION_FIELD.label,
				hint: MEDIA_EVICTION_FIELD.hint,
				checked: true,
				invalid: true,
				errors: [{ message: 'Invalid input: expected boolean, received string' }],
			}),
		)
		expect(html).toContain('data-invalid="true"')
		expect(html).toContain('aria-invalid="true"')
		expect(html).toContain('Invalid input: expected boolean, received string')
	})
})

describe('agent settings tool groups', () => {
	it('shows a control for every tool group in the schema, including the browser', () => {
		expect(TOOL_GROUPS.map(([name]) => name)).toEqual([...TOOL_APPROVAL_GROUPS])
		expect(TOOL_GROUPS.find(([name]) => name === 'browser')?.[1]).toBe('Browser')
	})
})

type Props = Record<string, unknown> & { children?: ReactNode }

/** Every element of one type in a tree. A closed Select leaves its options out of static markup. */
function elementsOf(options: { node: ReactNode; type: unknown }): ReactElement<Props>[] {
	return Children.toArray(options.node).flatMap((child) => {
		if (!isValidElement<Props>(child)) return []
		const nested = elementsOf({ node: child.props.children, type: options.type })
		return child.type === options.type ? [child, ...nested] : nested
	})
}

describe('agent settings browser engine', () => {
	const props = {
		id: 'engine',
		tools: parseDefinition({ ...minimal, tools: { browser: true } }).tools,
		onChange: (_: BrowserEngine) => {},
	}
	const selectOf = (overrides: Partial<typeof props>) =>
		elementsOf({ node: BrowserEngineField({ ...props, ...overrides }), type: Select })[0]

	it('is hidden while the browser is off', () => {
		const approvalOff = { ...props.tools.approval, browser: 'off' as const }
		for (const tools of [
			{ ...props.tools, browser: false },
			{ ...props.tools, approval: approvalOff },
		]) {
			expect(renderToStaticMarkup(createElement(BrowserEngineField, { ...props, tools }))).toBe('')
		}
	})

	it('shows a labelled picker with every engine while the browser is on', () => {
		const html = renderToStaticMarkup(createElement(BrowserEngineField, props))
		expect(html).toContain('for="engine"')
		expect(html).toContain('id="engine"')
		expect(html).toContain('Browser engine')
		expect(html).toContain(BROWSER_ENGINE_HINT)

		const items = elementsOf({ node: BrowserEngineField(props), type: SelectItem })
		expect(items.map((item) => [item.props.value, item.props.children])).toEqual(
			BROWSER_ENGINES.map((engine) => [engine, BROWSER_ENGINE_LABELS[engine]]),
		)
		expect([...BROWSER_ENGINES].sort()).toEqual(['chromium', 'kitesurf'])
	})

	it('reflects the current engine', () => {
		for (const browserEngine of BROWSER_ENGINES) {
			const tools = { ...props.tools, browserEngine }
			expect(selectOf({ tools })?.props.value).toBe(browserEngine)
		}
	})

	it('changes only tools.browserEngine, and keeps it when the browser is switched off and on', () => {
		const defaultValues = parseDefinition({ ...minimal, tools: { browser: true } })
		expect(defaultValues.tools.browserEngine).toBe('chromium')
		const form = new FormApi({ defaultValues, validators: { onChange: validateAgentDefinition } })
		form.mount()
		const select = selectOf({
			onChange: (engine) => form.setFieldValue('tools.browserEngine', engine),
		})
		const change = select?.props.onValueChange as (next: string) => void
		change('kitesurf')
		const changed = {
			...defaultValues,
			tools: { ...defaultValues.tools, browserEngine: 'kitesurf' },
		}
		expect(form.state.values).toEqual(changed)
		expect(form.state.isDefaultValue).toBe(false)

		form.setFieldValue('tools.browser', false)
		form.setFieldValue('tools.browser', true)
		expect(form.state.values).toEqual(changed)
		expect(parseDefinition(form.state.values).tools.browserEngine).toBe('kitesurf')
	})

	it('is disabled when the form is', () => {
		const trigger = (disabled: boolean) =>
			renderToStaticMarkup(createElement(BrowserEngineField, { ...props, disabled })).match(
				/<button[^>]*>/,
			)?.[0]
		expect(trigger(true)).toContain('disabled=""')
		expect(trigger(false)).not.toContain('disabled=""')
	})
})

describe('agent settings stop sequences helper', () => {
	it('exposes the schema bounds and field name', () => {
		expect(MAX_STOP_SEQUENCES).toBe(4)
		expect(MAX_STOP_SEQUENCE_CHARS).toBe(64)
		expect(STOP_SEQUENCES_FIELD_NAME).toBe('model.sampling.stopSequences')
	})

	it('trims entries and drops entries that are empty after trimming', () => {
		expect(normalizeStopSequences([' STOP ', '', '   ', 'END', '  plan  '])).toEqual([
			'STOP',
			'END',
			'plan',
		])
		expect(normalizeStopSequences(['  ', ''])).toEqual([])
	})

	it('accepts 1–4 non-empty entries up to 64 characters', () => {
		expect(stopSequenceProblem('STOP')).toBeNull()
		expect(stopSequenceProblem(` ${'x'.repeat(MAX_STOP_SEQUENCE_CHARS)} `)).toBeNull()
		for (const sequences of [['STOP'], ['a', 'b', 'c', 'd']]) {
			expect(stopSequencesFieldErrors(sequences)).toEqual({})
		}
	})

	it('rejects empty and whitespace-only entries with the schema message', () => {
		expect(stopSequenceProblem('')).toBe('Too small: expected string to have >=1 characters')
		expect(stopSequenceProblem('   ')).toBe('Too small: expected string to have >=1 characters')
		expect(stopSequencesFieldErrors([''])).toEqual({
			'model.sampling.stopSequences[0]': 'Too small: expected string to have >=1 characters',
		})
		expect(stopSequencesFieldErrors(['   '])).toEqual({
			'model.sampling.stopSequences[0]': 'Too small: expected string to have >=1 characters',
		})
	})

	it('rejects entries longer than 64 characters with the schema message', () => {
		const long = 'x'.repeat(MAX_STOP_SEQUENCE_CHARS + 1)
		expect(stopSequenceProblem(long)).toBe('Too big: expected string to have <=64 characters')
		expect(stopSequencesFieldErrors([long])).toEqual({
			'model.sampling.stopSequences[0]': 'Too big: expected string to have <=64 characters',
		})
	})

	it('rejects more than 4 entries with the schema message', () => {
		expect(stopSequencesFieldErrors(['a', 'b', 'c', 'd', 'e'])).toEqual({
			'model.sampling.stopSequences': 'Too big: expected array to have <=4 items',
		})
	})
})

describe('agent settings stop sequences schema', () => {
	it('defaults to an empty list and round-trips valid stop sequences', () => {
		expect(parseDefinition(minimal).model.sampling.stopSequences).toEqual([])
		const value = withStopSequences(['STOP', 'END'])
		expect(parseDefinition(value).model.sampling.stopSequences).toEqual(['STOP', 'END'])
		expect(validateAgentDefinition({ value })).toBeUndefined()
		expect(
			validateAgentDefinition({ value: withStopSequences(['a', 'b', 'c', 'd']) }),
		).toBeUndefined()
	})

	it('reports field errors identical to AgentDefinitionV1 for empty, >64, and >4 entries', () => {
		const cases: Array<{ sequences: string[]; path: string; message: string }> = [
			{
				sequences: [''],
				path: 'model.sampling.stopSequences[0]',
				message: 'Too small: expected string to have >=1 characters',
			},
			{
				sequences: ['x'.repeat(MAX_STOP_SEQUENCE_CHARS + 1)],
				path: 'model.sampling.stopSequences[0]',
				message: 'Too big: expected string to have <=64 characters',
			},
			{
				sequences: ['a', 'b', 'c', 'd', 'e'],
				path: 'model.sampling.stopSequences',
				message: 'Too big: expected array to have <=4 items',
			},
		]
		for (const { sequences, path, message } of cases) {
			const value = withStopSequences(sequences)
			const schemaMessage = AgentDefinitionV1.safeParse(value).error?.issues[0]?.message
			expect(fieldError(value, path)).toBe(schemaMessage)
			expect(fieldError(value, path)).toBe(message)
			expect(stopSequencesFieldErrors(sequences)).toEqual({ [path]: message })
		}
	})
})

describe('agent settings stop sequences UI', () => {
	it('trims an entry on blur and removes entries that are empty after trimming', () => {
		expect(blurStopSequenceEntry(['STOP', '  END  '], 1, '  END  ')).toEqual(['STOP', 'END'])
		expect(blurStopSequenceEntry([' STOP '], 0, ' STOP ')).toEqual(['STOP'])
		expect(blurStopSequenceEntry(['A', '   ', 'B'], 1, '   ')).toEqual(['A', 'B'])
		expect(blurStopSequenceEntry(['A', ''], 1, '')).toEqual(['A'])
	})

	it('renders the Stop sequences control with its rows, labels, and hint', () => {
		const html = renderToStaticMarkup(
			createElement(StopSequencesFieldView, {
				idPrefix: 'sampling-stopSequences',
				value: ['STOP', 'END'],
				onChange: () => {},
			}),
		)
		expect(html).toContain('Stop sequences')
		expect(html).toContain(STOP_SEQUENCES_HINT)
		expect(html).toContain('for="sampling-stopSequences-0"')
		expect(html).toContain('id="sampling-stopSequences-0"')
		expect(html).toContain('value="STOP"')
		expect(html).toContain('id="sampling-stopSequences-1"')
		expect(html).toContain('value="END"')
		expect(html).toContain('Remove stop sequence 1')
		expect(html).toContain('Remove stop sequence 2')
		expect(html).toContain('Add stop sequence')
	})

	it('disables adding a fifth stop sequence', () => {
		const addButton = (value: string[]) => {
			const html = renderToStaticMarkup(
				createElement(StopSequencesFieldView, {
					idPrefix: 'sampling-stopSequences',
					value,
					onChange: () => {},
				}),
			)
			const label = html.indexOf('Add stop sequence')
			return html.slice(html.lastIndexOf('<button', label), label)
		}
		expect(addButton(['a', 'b', 'c'])).not.toContain('disabled=""')
		expect(addButton(['a', 'b', 'c', 'd'])).toContain('disabled=""')
	})

	it('renders per-entry and array-level validation errors', () => {
		const html = renderToStaticMarkup(
			createElement(StopSequencesFieldView, {
				idPrefix: 'sampling-stopSequences',
				value: ['x'.repeat(MAX_STOP_SEQUENCE_CHARS + 1)],
				errors: [{ message: 'Too big: expected array to have <=4 items' }],
				onChange: () => {},
			}),
		)
		expect(html).toContain('data-invalid="true"')
		expect(html).toContain('aria-invalid="true"')
		expect(html).toContain('Too big: expected string to have &lt;=64 characters')
		expect(html).toContain('Too big: expected array to have &lt;=4 items')
	})
})

describe('agent settings MCP transport control', () => {
	it('offers Auto / SSE / Streamable HTTP mapped to the schema values in order', () => {
		expect(MCP_TRANSPORT_OPTIONS).toEqual([
			{ value: 'auto', label: 'Auto' },
			{ value: 'sse', label: 'SSE' },
			{ value: 'streamable-http', label: 'Streamable HTTP' },
		])
		expect(MCP_TRANSPORT_OPTIONS.map((o) => o.value)).toEqual([...MCP_TRANSPORT_TYPES])
	})

	it('renders every transport choice and marks the selected one', () => {
		for (const option of MCP_TRANSPORT_OPTIONS) {
			const html = renderToStaticMarkup(
				createElement(McpTransportSelectView, {
					id: 'mcp-transport',
					value: option.value as McpTransportType,
					ariaLabel: 'Transport for github',
				}),
			)
			expect(html).toContain('id="mcp-transport"')
			expect(html).toContain('aria-label="Transport for github"')
			for (const choice of MCP_TRANSPORT_OPTIONS) {
				expect(html).toContain(
					`<option value="${choice.value}"${choice.value === option.value ? ' selected=""' : ''}>${choice.label}</option>`,
				)
			}
		}
	})

	it('renders the Add server form with a transport picker defaulting to Auto', () => {
		const html = renderToStaticMarkup(
			createElement(AddMcpServer, { taken: [], disabled: false, onAdd: () => {} }),
		)
		expect(html).toContain('Transport')
		expect(html).toMatch(/id="[^"]*-transport"/)
		expect(html).toContain(MCP_TRANSPORT_HINT)
		expect(html).toContain('<option value="auto" selected="">Auto</option>')
		expect(html).toContain('<option value="sse">SSE</option>')
		expect(html).toContain('<option value="streamable-http">Streamable HTTP</option>')
	})

	it('builds new servers and persists each transport through the definition form', () => {
		for (const transport of MCP_TRANSPORT_TYPES) {
			const server = newMcpServer({
				name: 'github',
				url: 'https://mcp.example.com/mcp',
				transport,
			})
			expect(server).toEqual({
				name: 'github',
				url: 'https://mcp.example.com/mcp',
				transport,
				approval: 'auto',
				elicitation: 'off',
			})
			const definition = parseDefinition(withMcpServers([server]))
			expect(definition.mcp.servers[0]?.transport).toBe(transport)
			expect(validateAgentDefinition({ value: definition })).toBeUndefined()
		}
	})

	it('addresses the configured form field path and rejects an unknown transport', () => {
		expect(mcpServerFieldPath(0, 'transport')).toBe('mcp.servers[0].transport')
		expect(mcpServerFieldPath(2, 'approval')).toBe('mcp.servers[2].approval')

		const invalid = withMcpServers([
			{ name: 'x', url: 'https://mcp.example.com/mcp', transport: 'stdio', approval: 'auto' },
		] as unknown as AgentDefinition['mcp']['servers'])
		const error = fieldError(invalid, 'mcp.servers[0].transport')
		expect(error).toBeDefined()
		expect(error).toBe(AgentDefinitionV1.safeParse(invalid).error?.issues[0]?.message)
	})
})

describe('agent settings provider options gating', () => {
	it('maps model provider families to the matching vendor control group', () => {
		const cases: Array<[string, string | null]> = [
			['anthropic/claude-sonnet-4', 'anthropic'],
			['openai/gpt-5', 'openai'],
			['google/gemini-2.5-pro', 'google'],
			['@cf/meta/llama-3.3', null],
			['@hf/google/gemma', null],
			['deepseek/deepseek-chat', null],
		]
		for (const [modelId, expected] of cases) {
			expect(providerOptionsVendor(modelId)).toBe(expected)
			const provider = modelProviderOf(modelId)
			expect(providerOptionsVendor(modelId)).toBe(
				provider === 'anthropic' || provider === 'openai' || provider === 'google'
					? provider
					: null,
			)
		}
	})

	it('renders only the controls for the selected model provider family', () => {
		const renderFor = (modelId: string) =>
			renderToStaticMarkup(
				createElement(ProviderOptionsFieldView, {
					modelId,
					value: emptyProviderOptions,
					onChange: () => {},
				}),
			)

		const anthropic = renderFor('anthropic/claude-sonnet-4')
		expect(anthropic).toContain('data-provider-options-vendor="anthropic"')
		expect(anthropic).toContain('Provider options')
		expect(anthropic).toContain(PROVIDER_OPTIONS_HINT)
		expect(anthropic).toContain('Anthropic thinking budget (tokens)')
		expect(anthropic).toContain('id="provider-options-anthropic-thinkingBudgetTokens"')
		expect(anthropic).toContain('min="1024"')
		expect(anthropic).toContain('max="64000"')
		expect(anthropic).not.toContain('Parallel tool calls')
		expect(anthropic).not.toContain('OpenAI text verbosity')
		expect(anthropic).not.toContain('Google thinking budget')

		const openai = renderFor('openai/gpt-5')
		expect(openai).toContain('data-provider-options-vendor="openai"')
		expect(openai).toContain('Parallel tool calls')
		expect(openai).toContain('role="switch"')
		expect(openai).toContain('OpenAI text verbosity')
		expect(openai).toContain('<option value="" selected="">Provider default</option>')
		for (const level of OPENAI_TEXT_VERBOSITY_LEVELS) {
			expect(openai).toContain(`<option value="${level}">`)
		}
		expect(openai).not.toContain('Anthropic thinking budget')
		expect(openai).not.toContain('Google thinking budget')

		const google = renderFor('google/gemini-2.5-pro')
		expect(google).toContain('data-provider-options-vendor="google"')
		expect(google).toContain('Google thinking budget (tokens)')
		expect(google).toContain('id="provider-options-google-thinkingBudget"')
		expect(google).toContain('min="0"')
		expect(google).toContain('max="32768"')
		expect(google).not.toContain('Anthropic thinking budget')
		expect(google).not.toContain('Parallel tool calls')

		for (const modelId of ['@cf/meta/llama-3.3', 'deepseek/deepseek-chat']) {
			const none = renderFor(modelId)
			expect(none).toContain('data-provider-options-vendor="none"')
			expect(none).toContain('does not accept vendor provider options')
			expect(none).not.toContain('Anthropic thinking budget')
			expect(none).not.toContain('Parallel tool calls')
			expect(none).not.toContain('Google thinking budget')
		}
	})

	it('renders current values, selected verbosity, and the parallel tool calls switch', () => {
		const anthropic = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'anthropic/claude-sonnet-4',
				value: ModelProviderOptions.parse({
					anthropic: { thinkingBudgetTokens: 2048 },
				}),
				onChange: () => {},
			}),
		)
		expect(anthropic).toContain('value="2048"')

		const openai = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'openai/gpt-5',
				value: ModelProviderOptions.parse({
					openai: { parallelToolCalls: true, textVerbosity: 'high' },
				}),
				onChange: () => {},
			}),
		)
		expect(openai).toContain('aria-checked="true"')
		expect(openai).toContain('<option value="high" selected="">High</option>')
		expect(openai).toContain('Use provider default for parallel tool calls')

		const openaiDefault = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'openai/gpt-5',
				value: emptyProviderOptions,
				onChange: () => {},
			}),
		)
		expect(openaiDefault).toContain('aria-checked="false"')
		expect(openaiDefault).not.toContain('Use provider default for parallel tool calls')

		const google = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'google/gemini-2.5-pro',
				value: ModelProviderOptions.parse({ google: { thinkingBudget: 512 } }),
				onChange: () => {},
			}),
		)
		expect(google).toContain('value="512"')
	})
})

describe('agent settings provider options validation', () => {
	it('exposes the schema limits and allowed verbosity levels', () => {
		expect(PROVIDER_OPTIONS_FIELD_NAME).toBe('model.providerOptions')
		expect([ANTHROPIC_THINKING_BUDGET_MIN, ANTHROPIC_THINKING_BUDGET_MAX]).toEqual([1024, 64_000])
		expect([GOOGLE_THINKING_BUDGET_MIN, GOOGLE_THINKING_BUDGET_MAX]).toEqual([0, 32_768])
		expect(OPENAI_TEXT_VERBOSITY_LEVELS).toEqual(['low', 'medium', 'high'])
	})

	it('accepts schema boundary values for each vendor', () => {
		const valid = [
			ModelProviderOptions.parse({ anthropic: { thinkingBudgetTokens: 1024 } }),
			ModelProviderOptions.parse({ anthropic: { thinkingBudgetTokens: 64_000 } }),
			ModelProviderOptions.parse({ openai: { parallelToolCalls: true } }),
			ModelProviderOptions.parse({ openai: { parallelToolCalls: false } }),
			ModelProviderOptions.parse({ openai: { textVerbosity: 'low' } }),
			ModelProviderOptions.parse({ openai: { textVerbosity: 'medium' } }),
			ModelProviderOptions.parse({ openai: { textVerbosity: 'high' } }),
			ModelProviderOptions.parse({ google: { thinkingBudget: 0 } }),
			ModelProviderOptions.parse({ google: { thinkingBudget: 32_768 } }),
		]
		for (const value of valid) {
			expect(providerOptionsFieldErrors(value)).toEqual({})
			expect(validateAgentDefinition({ value: withProviderOptions(value) })).toBeUndefined()
		}
	})

	it('reports field errors identical to AgentDefinitionV1 for out-of-range and wrong-type values', () => {
		const bad = (value: unknown) => value as AgentDefinition['model']['providerOptions']
		const cases: Array<{ value: AgentDefinition['model']['providerOptions']; path: string }> = [
			{
				value: bad({ ...emptyProviderOptions, anthropic: { thinkingBudgetTokens: 1023 } }),
				path: 'model.providerOptions.anthropic.thinkingBudgetTokens',
			},
			{
				value: bad({ ...emptyProviderOptions, anthropic: { thinkingBudgetTokens: 64_001 } }),
				path: 'model.providerOptions.anthropic.thinkingBudgetTokens',
			},
			{
				value: bad({ ...emptyProviderOptions, google: { thinkingBudget: -1 } }),
				path: 'model.providerOptions.google.thinkingBudget',
			},
			{
				value: bad({ ...emptyProviderOptions, google: { thinkingBudget: 32_769 } }),
				path: 'model.providerOptions.google.thinkingBudget',
			},
			{
				value: bad({ ...emptyProviderOptions, openai: { textVerbosity: 'extreme' } }),
				path: 'model.providerOptions.openai.textVerbosity',
			},
			{
				value: bad({ ...emptyProviderOptions, openai: { parallelToolCalls: 'yes' } }),
				path: 'model.providerOptions.openai.parallelToolCalls',
			},
		]
		for (const { value, path } of cases) {
			const definition = withProviderOptions(value)
			const schemaMessage = AgentDefinitionV1.safeParse(definition).error?.issues[0]?.message
			expect(schemaMessage).toBeDefined()
			expect(fieldError(definition, path)).toBe(schemaMessage)
			expect(providerOptionsFieldErrors(value)).toEqual({ [path]: schemaMessage })
		}
	})

	it('rejects cloudflare provider options in schema validation', () => {
		const errors = providerOptionsFieldErrors({
			cloudflare: { metadata: { org: 'spoof' } },
		})
		expect(Object.keys(errors).length).toBeGreaterThan(0)
		expect(Object.keys(errors)[0]).toMatch(/^model\.providerOptions/)
	})

	it('renders validation errors on provider option controls', () => {
		const invalidAnthropic = {
			...emptyProviderOptions,
			anthropic: { thinkingBudgetTokens: 512 },
		} as AgentDefinition['model']['providerOptions']
		const anthropic = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'anthropic/claude-sonnet-4',
				value: invalidAnthropic,
				onChange: () => {},
			}),
		)
		expect(anthropic).toContain('data-invalid="true"')
		expect(anthropic).toContain('aria-invalid="true"')
		expect(anthropic).toContain('Too small')

		const invalidOpenai = {
			...emptyProviderOptions,
			openai: { textVerbosity: 'extreme' },
		} as unknown as AgentDefinition['model']['providerOptions']
		const openai = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'openai/gpt-5',
				value: invalidOpenai,
				onChange: () => {},
			}),
		)
		expect(openai).toContain('data-invalid="true"')
		expect(openai).toContain('aria-invalid="true"')
		expect(openai).toContain('Invalid option')
	})
})

describe('agent settings groups', () => {
	/** Dotted paths of every object, scalar and list in the definition. */
	const leafPaths = (value: object, prefix = ''): string[] =>
		Object.entries(value).flatMap(([key, child]: [string, unknown]) =>
			child !== null && typeof child === 'object' && !Array.isArray(child)
				? leafPaths(child, `${prefix}${key}.`)
				: [`${prefix}${key}`],
		)

	it('should place every definition field on a tab, so no validation error is unreachable', () => {
		const homeless = leafPaths(base)
			.filter((path) => path !== 'schema' && path !== 'host')
			.filter((path) => {
				const root = path.split('.')[0]
				return (
					SETTINGS_TABS.filter(({ fields }) => fields.some((field) => field === root)).length !== 1
				)
			})
		expect(homeless).toEqual([])
	})

	it('should list only real definition fields in the advanced groups', () => {
		const paths = leafPaths({ ...base, loop: { ...base.loop, maxSteps: 1 } })
		for (const { fields } of Object.values(ADVANCED_GROUPS))
			for (const field of fields)
				expect(
					paths.some((path) => path === field || path.startsWith(`${field}.`)),
					field,
				).toBe(true)
	})

	it('should count only the settings that differ from their defaults', () => {
		const groups = Object.keys(ADVANCED_GROUPS) as AdvancedGroupId[]
		for (const group of groups) expect(customizedCount({ definition: base, group }), group).toBe(0)
		const changed = withStopSequences(['END'])
		changed.model.sampling.temperature = 0
		expect(customizedCount({ definition: changed, group: 'model' })).toBe(2)
		expect(customizedCount({ definition: withLoop({ maxSteps: 40 }), group: 'conversation' })).toBe(
			1,
		)
	})

	it('should open the group that holds a problem, staying on the current tab when it has one', () => {
		const problems = ['schedules.maxPerAgent', 'model.sampling.stopSequences[1]', 'blocks[0].label']
		expect(locateProblems({ problems, currentTab: 'voice' })).toEqual({
			tab: 'capabilities',
			groups: [],
		})
		expect(locateProblems({ problems, currentTab: 'advanced' })).toEqual({
			tab: 'advanced',
			groups: ['model'],
		})
		expect(locateProblems({ problems, currentTab: 'capabilities' })).toEqual({
			tab: 'capabilities',
			groups: [],
		})
		expect(locateProblems({ problems, currentTab: 'automations' })).toEqual({
			tab: 'automations',
			groups: ['schedules'],
		})
		expect(locateProblems({ problems: [], currentTab: 'voice' })).toEqual({
			tab: 'voice',
			groups: [],
		})
	})

	const renderGroup = (props: { open: boolean; customized: number; hasProblem: boolean }) =>
		renderToStaticMarkup(
			createElement(AdvancedGroup, {
				group: 'compaction',
				disabled: true,
				onOpenChange: () => {},
				children: 'fields',
				...props,
			}),
		)

	it('should hint at changed values and problems while closed, keeping the fields mounted', () => {
		const plain = renderGroup({ open: false, customized: 0, hasProblem: false })
		expect(plain).toContain('aria-expanded="false"')
		expect(plain).toContain('fields')
		expect(plain).not.toContain('customized')
		expect(renderGroup({ open: false, customized: 2, hasProblem: false })).toContain('2 customized')
		const broken = renderGroup({ open: false, customized: 2, hasProblem: true })
		expect(broken).toContain('Needs fixing')
		expect(broken).not.toContain('customized')
	})

	it('should leave the header enabled when the fields inside are read-only', () => {
		const html = renderGroup({ open: true, customized: 0, hasProblem: false })
		expect(html).toContain('aria-expanded="true"')
		expect(html.slice(0, html.indexOf('</button>'))).not.toContain('disabled=""')
		expect(html.slice(html.indexOf('<fieldset'))).toContain('disabled=""')
	})

	it('should offer to reset saved options of a vendor the chat model does not use', () => {
		const html = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'openai/gpt-5',
				value: {
					...emptyProviderOptions,
					anthropic: { ...emptyProviderOptions.anthropic, thinkingBudgetTokens: 1 },
				},
				onChange: () => {},
			}),
		)
		expect(html).toContain('Reset anthropic options')
		expect(html).toContain('data-problem="true"')
	})
})
