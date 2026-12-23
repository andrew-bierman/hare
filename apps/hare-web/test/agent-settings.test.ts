import { AgentDefinitionV1, type AgentDefinition, parseDefinition } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { blurStopSequenceEntry, StopSequencesFieldView } from '../src/components/agent-settings'
import { SwitchFieldView } from '../src/components/settings-fields'
import { LOOP_FIELDS, MEDIA_EVICTION_FIELD } from '../src/lib/agent-loop-settings'
import {
	MAX_STOP_SEQUENCES,
	MAX_STOP_SEQUENCE_CHARS,
	normalizeStopSequences,
	STOP_SEQUENCES_FIELD_NAME,
	STOP_SEQUENCES_HINT,
	stopSequenceProblem,
	stopSequencesFieldErrors,
} from '../src/lib/agent-sampling'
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

const fieldError = (value: AgentDefinition, name: string) =>
	validateAgentDefinition({ value })?.fields[name]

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
			hint: 'A turn with no progress for 10–1800 seconds is stopped.',
			min: 10_000,
			max: 1_800_000,
			scale: 1000,
		})

		const defaults = parseDefinition(minimal)
		expect(defaults.loop.maxSteps).toBe(20)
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
