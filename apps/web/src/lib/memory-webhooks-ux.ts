// Pure UX helpers for AgentMemory, AgentWebhooks curl presets, and Workflow StepCard metadata.
import type { WorkflowStep } from '@/lib/workflow-edit'

export type WebhookPayloadPresetId = 'ping' | 'ticket' | 'alert'

export interface WebhookPayloadPreset {
	readonly id: WebhookPayloadPresetId
	readonly label: string
	readonly description: string
}

export const WEBHOOK_PAYLOAD_PRESETS: readonly WebhookPayloadPreset[] = [
	{
		id: 'ping',
		label: 'Ping',
		description: 'Minimal connectivity check payload',
	},
	{
		id: 'ticket',
		label: 'Support ticket',
		description: 'Customer issue payload with priority & sender',
	},
	{
		id: 'alert',
		label: 'Alert',
		description: 'Operational incident payload with severity & service',
	},
]

export const STANDARD_WEBHOOK_HEADERS = [
	'webhook-id',
	'webhook-timestamp',
	'webhook-signature',
] as const

/** Zero-regex single-pass word count for AgentMemory editor stats. */
export function countMemoryWords(text: string): number {
	let words = 0
	let inWord = false
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		const isSpace = code === 32 || code === 9 || code === 10 || code === 13 || code === 12
		if (isSpace) {
			inWord = false
		} else if (!inWord) {
			words += 1
			inWord = true
		}
	}
	return words
}

/** Builds a safe Markdown filename for downloading a member's agent memory. */
export function buildMemoryFilename(agentId: string): string {
	const cleaned = agentId
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
	return `memory-${cleaned || 'agent'}.md`
}

function escapeSingleQuotedShell(value: string): string {
	return value.replaceAll("'", "'\\''")
}

function buildPresetPayload(
	presetId: WebhookPayloadPresetId,
	workflow?: string | null,
): Record<string, unknown> {
	const eventPrefix = workflow ? `workflow.${workflow}` : 'agent'
	switch (presetId) {
		case 'ticket':
			return {
				event: `${eventPrefix}.ticket_opened`,
				ticketId: 'SUP-1042',
				priority: 'high',
				summary: 'Customer unable to complete SSO sign-in',
			}
		case 'alert':
			return {
				event: `${eventPrefix}.alert_fired`,
				service: 'checkout-api',
				severity: 'critical',
				summary: 'Error rate exceeded 5% over 5 minutes',
			}
		default:
			return {
				event: workflow ? `workflow.${workflow}.test` : 'agent.ping',
				message: 'Hello from webhook test',
			}
	}
}

/** Builds a Standard Webhooks HMAC-SHA256 `curl` test command for the selected payload preset. */
export function buildWebhookPresetCurl(options: {
	url: string
	secret?: string | null
	workflow?: string | null
	presetId?: WebhookPayloadPresetId
}): string {
	const safeUrl = escapeSingleQuotedShell(options.url)
	const secretValue = options.secret?.trim()
		? escapeSingleQuotedShell(options.secret.trim())
		: 'whsec_YOUR_WEBHOOK_SECRET'
	const payload = JSON.stringify(buildPresetPayload(options.presetId ?? 'ping', options.workflow))
	const safePayload = escapeSingleQuotedShell(payload)

	return [
		`SECRET='${secretValue}'`,
		`BODY='${safePayload}'`,
		'ID="msg_$(date +%s)"',
		'TS="$(date +%s)"',
		'RAW_KEY=$(printf "%s" "${SECRET#whsec_}" | base64 -d | xxd -p -c 256)',
		'SIG=$(printf "%s.%s.%s" "$ID" "$TS" "$BODY" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:$RAW_KEY" -binary | base64)',
		`curl -X POST '${safeUrl}' \\`,
		'  -H "Content-Type: application/json" \\',
		'  -H "webhook-id: $ID" \\',
		'  -H "webhook-timestamp: $TS" \\',
		'  -H "webhook-signature: v1,$SIG" \\',
		'  --data "$BODY"',
	].join('\n')
}

export interface StepCardMetaBadge {
	readonly key: string
	readonly label: string
}

/** Extracts concise scannable metadata badges for a workflow StepCard header. */
export function summarizeStepCardMeta(step: WorkflowStep): StepCardMetaBadge[] {
	const badges: StepCardMetaBadge[] = []
	if (step.needs.length > 0) {
		badges.push({
			key: 'needs',
			label: `After ${step.needs.length}`,
		})
	}
	if (step.when) {
		badges.push({
			key: 'when',
			label: 'Conditional',
		})
	}
	if (step.type === 'agent') {
		if (step.agentId) {
			badges.push({
				key: 'agent',
				label: 'Delegated',
			})
		}
		if (typeof step.retries === 'number' && step.retries > 0) {
			badges.push({
				key: 'retries',
				label: `${step.retries} ${step.retries === 1 ? 'retry' : 'retries'}`,
			})
		}
		if (step.onError === 'continue') {
			badges.push({
				key: 'onError',
				label: 'Continue on error',
			})
		}
	}
	return badges
}

/** Appends a workflow template token (e.g. `{{input}}`) to a prompt with smart whitespace. */
export function appendTemplateVariable(currentText: string, token: string): string {
	if (!currentText) return token
	const lastChar = currentText[currentText.length - 1]
	const needsSpace = lastChar !== ' ' && lastChar !== '\n' && lastChar !== '\t'
	return needsSpace ? `${currentText} ${token}` : `${currentText}${token}`
}
