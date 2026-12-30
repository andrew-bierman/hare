// Pure helpers for MCP elicitation expiration/progress badges and OAuth consent scope risk classification.
import type { ElicitationField } from '@hare/definition'
import type { Draft } from '@/lib/elicitation-ui'

export type ScopeRiskLevel = 'read' | 'write' | 'admin' | 'custom'

export interface ElicitationExpiryInfo {
	hasExpiry: boolean
	expired: boolean
	urgent: boolean
	label: string | null
}

export interface ElicitationFieldProgress {
	total: number
	requiredTotal: number
	requiredFilled: number
}

/** Formats an elicitation prompt's expiration timestamp relative to `nowMs`. */
export function formatElicitationExpiry(
	expiresAt: number | undefined,
	nowMs: number,
): ElicitationExpiryInfo {
	if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
		return { hasExpiry: false, expired: false, urgent: false, label: null }
	}
	const remainingMs = expiresAt - nowMs
	if (remainingMs <= 0) {
		return { hasExpiry: true, expired: true, urgent: true, label: 'Expired' }
	}
	const totalSeconds = Math.ceil(remainingMs / 1000)
	const urgent = totalSeconds <= 30
	if (totalSeconds < 60) {
		return { hasExpiry: true, expired: false, urgent, label: `Expires in ${totalSeconds}s` }
	}
	const minutes = Math.floor(totalSeconds / 60)
	const seconds = totalSeconds % 60
	const label = seconds > 0 ? `Expires in ${minutes}m ${seconds}s` : `Expires in ${minutes}m`
	return { hasExpiry: true, expired: false, urgent, label }
}

/** Counts required fields filled in the current elicitation form draft. */
export function countElicitationFieldProgress(
	fields: readonly ElicitationField[],
	draft: Draft,
): ElicitationFieldProgress {
	let requiredTotal = 0
	let requiredFilled = 0

	for (const field of fields) {
		if (!field.required) continue
		requiredTotal += 1
		const value = draft[field.key]
		if (field.type === 'boolean') {
			// Booleans always submit true or false once rendered.
			requiredFilled += 1
		} else if (field.type === 'multiselect') {
			if (Array.isArray(value) && value.length > 0) requiredFilled += 1
		} else if (typeof value === 'string' && value.trim().length > 0) {
			requiredFilled += 1
		}
	}

	return {
		total: fields.length,
		requiredTotal,
		requiredFilled,
	}
}

/** Classifies an OAuth/MCP scope into a human-scannable permission risk tier. */
export function classifyMcpScopeRisk(scope: string): {
	level: ScopeRiskLevel
	badgeLabel: string
} {
	if (scope === 'hare:admin' || scope.endsWith(':admin')) {
		return { level: 'admin', badgeLabel: 'Admin access' }
	}
	if (scope === 'hare:write' || scope.endsWith(':write')) {
		return { level: 'write', badgeLabel: 'Write access' }
	}
	if (scope === 'hare:read' || scope.endsWith(':read')) {
		return { level: 'read', badgeLabel: 'Read-only' }
	}
	return { level: 'custom', badgeLabel: 'Custom scope' }
}
