// How the app names model sources and paying credentials, and that destructive secret actions ask first.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AddMcpServer } from '../src/components/agent-settings/mcp-section'
import { ConfirmButton } from '../src/components/confirm-button'
import { LedgerList, type LedgerRow } from '../src/components/ledger-list'
import { costSourceLabel, credentialLabel, ledgerEntryLabel } from '../src/lib/ledger-labels'
import { modelSourceLabel } from '../src/lib/model-source'

const charge: LedgerRow = {
	id: 'entry-1',
	kind: 'charge',
	microUsd: -12_500,
	baseMicroUsd: 10_000,
	ref: 'turn-1:0',
	agentId: 'agent-1',
	agentName: 'Research helper',
	turnId: 'turn-1',
	step: 0,
	meter: 'tokens',
	model: 'openai/gpt-5',
	fallback: false,
	credential: 'credits',
	costSource: 'catalog',
	adjusts: null,
	at: Date.UTC(2026, 11, 1, 12),
}

describe('modelSourceLabel', () => {
	it('should tell apart models that share a name but not a source', () => {
		expect(modelSourceLabel('@cf/openai/gpt-oss-120b')).toBe('Workers AI')
		expect(modelSourceLabel('@hf/nousresearch/hermes-2-pro-mistral-7b')).toBe('Workers AI')
		expect(modelSourceLabel('openai/gpt-oss-120b')).toBe('AI Gateway')
		expect(modelSourceLabel('custom-acme/gpt-oss-120b')).toBe('AI Gateway custom provider')
	})

	it('should claim no source for an id it does not recognize', () => {
		expect(modelSourceLabel('mystery')).toBeNull()
	})
})

describe('ledger labels', () => {
	it('should name the meter on a charge and the kind on other entries', () => {
		expect(ledgerEntryLabel({ kind: 'charge', meter: 'voice_sec' })).toBe('Voice')
		expect(ledgerEntryLabel({ kind: 'charge', meter: 'web_search' })).toBe('Web search')
		expect(ledgerEntryLabel({ kind: 'grant', meter: null })).toBe('Credit grant')
	})

	it('should not say credits paid on a self-hosted deployment', () => {
		expect(credentialLabel({ credential: 'credits', mode: 'hosted' })).toBe('Hare credits')
		expect(credentialLabel({ credential: 'credits', mode: 'self' })).toBe('Self-hosted account')
		expect(credentialLabel({ credential: null, mode: 'self' })).toBeNull()
		// Usage on the org's own key is shown as not billed.
		expect(credentialLabel({ credential: 'byok', mode: 'hosted' })).toBe('Your provider key')
		expect(ledgerEntryLabel({ kind: 'charge', meter: 'byok_fee' })).toBe(
			'Own provider key (not billed)',
		)
	})

	it('should show values it does not know as they are', () => {
		expect(ledgerEntryLabel({ kind: 'charge', meter: 'new_meter' })).toBe('new_meter')
		expect(credentialLabel({ credential: 'other', mode: 'hosted' })).toBe('other')
		expect(costSourceLabel('other')).toBe('other')
		expect(costSourceLabel(null)).toBeNull()
	})
})

describe('LedgerList', () => {
	it('should show the amount, agent, model and paying credential in each row', () => {
		const html = renderToStaticMarkup(
			createElement(LedgerList, { rows: [{ ...charge, fallback: true }], mode: 'hosted' }),
		)
		expect(html).toContain('Model tokens')
		expect(html).toContain('Research helper')
		expect(html).toContain('openai/gpt-5 (fallback)')
		expect(html).toContain('Paid with Hare credits')
		expect(html).toContain('(-12,500 µ$)')
	})

	it('should leave out the model and credential on a grant', () => {
		const grant: LedgerRow = {
			...charge,
			kind: 'grant',
			microUsd: 5_000_000,
			meter: null,
			model: null,
			credential: null,
		}
		const html = renderToStaticMarkup(createElement(LedgerList, { rows: [grant], mode: 'hosted' }))
		expect(html).toContain('Credit grant')
		expect(html).not.toContain('Paid with')
		expect(html).not.toContain('font-mono')
	})
})

describe('ConfirmButton', () => {
	const render = (pending: boolean, onConfirm = vi.fn()) =>
		renderToStaticMarkup(
			createElement(ConfirmButton, {
				label: 'Rotate secret',
				title: 'Rotate the signing secret?',
				description: 'The current secret stops working right away.',
				pending,
				onConfirm,
			}),
		)

	it('should open a dialog instead of acting or submitting the surrounding form', () => {
		const onConfirm = vi.fn()
		const html = render(false, onConfirm)
		expect(html).toContain('type="button"')
		expect(html).toContain('aria-haspopup="dialog"')
		expect(html).toContain('Rotate secret')
		expect(onConfirm).not.toHaveBeenCalled()
	})

	it('should be disabled while the action runs', () => {
		expect(render(true)).toMatch(/<button[^>]*disabled=""/)
		expect(render(false)).not.toMatch(/<button[^>]*disabled=""/)
	})
})

describe('AddMcpServer', () => {
	it('should stop phones capitalizing the server name, which must be lowercase', () => {
		const html = renderToStaticMarkup(
			createElement(AddMcpServer, { taken: [], disabled: false, onAdd: () => {} }),
		)
		expect(html).toMatch(/<input[^>]*autocapitalize="none"[^>]*>/i)
	})
})
