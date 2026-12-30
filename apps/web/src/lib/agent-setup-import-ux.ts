// Pure UX helpers for agent export/import previews and template setup checklists.

export interface ImportNoticeRecord {
	kind?: unknown
	field?: unknown
	from?: unknown
	to?: unknown
	count?: unknown
	[key: string]: unknown
}

export interface ClassifiedImportNotice {
	readonly severity: 'warning' | 'info'
	readonly badge: string
	readonly text: string
}

export interface ImportPreviewSnapshot {
	readonly notices: readonly ImportNoticeRecord[]
	readonly preview: {
		readonly name: string
		readonly model: {
			readonly id: string
			readonly fallbackId: string
			readonly reasoningEffort: string
		}
		readonly voice: {
			readonly enabled: boolean
			readonly ttsModel: string
			readonly sttModel: string
			readonly speaker: string
		}
		readonly tools: readonly string[]
		readonly mcpServers: readonly {
			readonly name: string
			readonly url: string
			readonly approval: string
		}[]
	}
}

export interface ImportPreviewSummaryStats {
	readonly toolCount: number
	readonly mcpServerCount: number
	readonly noticeCount: number
	readonly warningCount: number
	readonly hasModelFallback: boolean
	readonly hasVoice: boolean
	readonly hasDroppedLinks: boolean
	readonly hasModelChanges: boolean
}

function fieldText(value: unknown): string {
	if (typeof value === 'string') return value
	if (typeof value === 'number' || typeof value === 'boolean') return String(value)
	return ''
}

/** Formats an import compatibility notice with a scannable severity and badge label. */
export function classifyImportNotice(notice: ImportNoticeRecord): ClassifiedImportNotice {
	switch (notice.kind) {
		case 'model-swapped':
			return {
				severity: 'warning',
				badge: 'Model swapped',
				text: `${fieldText(notice.field)}: ${fieldText(notice.from)} is not offered here, using ${fieldText(notice.to)} instead.`,
			}
		case 'setting-reset':
			return {
				severity: 'info',
				badge: 'Setting reset',
				text: `${fieldText(notice.field)}: ${fieldText(notice.from)} is not available on this model, using ${fieldText(notice.to)} instead.`,
			}
		case 'subagents-dropped':
			return {
				severity: 'warning',
				badge: 'Sub-agents dropped',
				text: `${fieldText(notice.count)} sub-agent link(s) will be dropped — they belong to another organization.`,
			}
		case 'workflow-agents-dropped':
			return {
				severity: 'warning',
				badge: 'Workflow targets reset',
				text: `${fieldText(notice.count)} workflow step(s) will run on the imported agent — the agents they name belong to another organization.`,
			}
		default:
			return {
				severity: 'info',
				badge: 'Notice',
				text: JSON.stringify(notice),
			}
	}
}

/** Summarizes capabilities and compatibility changes for an agent import preview. */
export function summarizeImportPreview(snapshot: ImportPreviewSnapshot): ImportPreviewSummaryStats {
	let warningCount = 0
	let hasDroppedLinks = false
	let hasModelChanges = false
	for (const notice of snapshot.notices) {
		const classified = classifyImportNotice(notice)
		if (classified.severity === 'warning') warningCount += 1
		if (notice.kind === 'subagents-dropped' || notice.kind === 'workflow-agents-dropped') {
			hasDroppedLinks = true
		}
		if (notice.kind === 'model-swapped' || notice.kind === 'setting-reset') {
			hasModelChanges = true
		}
	}
	const { model, voice, tools, mcpServers } = snapshot.preview
	return {
		toolCount: tools.length,
		mcpServerCount: mcpServers.length,
		noticeCount: snapshot.notices.length,
		warningCount,
		hasModelFallback: Boolean(model.fallbackId && model.fallbackId !== model.id),
		hasVoice: Boolean(voice.enabled),
		hasDroppedLinks,
		hasModelChanges,
	}
}

/** Computes a clamped 0-100 integer percentage for template setup checklists. */
export function setupProgressPercent(doneCount: number, total: number): number {
	if (!Number.isFinite(doneCount) || !Number.isFinite(total) || total <= 0) return 0
	return Math.max(0, Math.min(100, Math.round((doneCount / total) * 100)))
}

/** Formats a byte size concisely for imported JSON files. */
export function formatImportFileBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
	if (bytes < 1024) return `${Math.round(bytes)} B`
	const kb = bytes / 1024
	if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
	const mb = kb / 1024
	return `${mb.toFixed(1)} MB`
}
