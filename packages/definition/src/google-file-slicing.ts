import { z } from 'zod'

/** The key under a file part's `google` provider options that carries its slicing controls. */
export const GEMINI_FILE_SLICING_KEY = 'file_slicing'

const Page = z.number().int().min(1)
const Offset = z.string().regex(/^\d+(?:\.\d+)?s$/, 'Use seconds with an "s" suffix, e.g. "10.5s"')

export const GEMINI_CONTENT_LAYERS = {
	document: ['page_image', 'page_text'],
	spreadsheet: ['data', 'formulas', 'visual'],
	video: ['frames', 'audio', 'transcript'],
	audio: [],
	image: [],
} as const

/**
 * Which slice of one file a `google/*` model reads. Names follow the Gemini API; which fields apply
 * depends on the file's media type (`resolveGeminiFileSlicing`).
 */
export const GeminiFileSlicing = z.strictObject({
	content_layers: z
		.array(
			z.enum([
				...GEMINI_CONTENT_LAYERS.document,
				...GEMINI_CONTENT_LAYERS.spreadsheet,
				...GEMINI_CONTENT_LAYERS.video,
			]),
		)
		.min(1)
		.optional(),
	/** 1-based and inclusive. */
	start_page: Page.optional(),
	end_page: Page.optional(),
	/** 1-based, in workbook order. */
	sheet_index: Page.optional(),
	/** An A1 cell or range, such as `B5` or `A1:C5`. */
	visible_cells: z
		.string()
		.regex(/^[A-Za-z]{1,3}[1-9]\d*(?::[A-Za-z]{1,3}[1-9]\d*)?$/, 'Use an A1 cell or range')
		.optional(),
	start_offset: Offset.optional(),
	end_offset: Offset.optional(),
	/** Frames sampled per second, in (0, 24]. */
	fps: z.number().gt(0).max(24).optional(),
	resolution: z.enum(['low', 'medium', 'high']).optional(),
})
export type GeminiFileSlicing = z.output<typeof GeminiFileSlicing>

export type GeminiFileKind = keyof typeof GEMINI_CONTENT_LAYERS

type Layer<K extends GeminiFileKind> = (typeof GEMINI_CONTENT_LAYERS)[K][number]
type Slice<K extends GeminiFileKind, F extends keyof GeminiFileSlicing> = {
	kind: K
	slicing: Pick<GeminiFileSlicing, F> & { content_layers?: Layer<K>[] }
}

/** Slicing whose fields are known to apply to the file's kind. */
export type ResolvedGeminiFileSlicing =
	| Slice<'document', 'start_page' | 'end_page' | 'resolution'>
	| Slice<'spreadsheet', 'sheet_index' | 'visible_cells' | 'resolution'>
	| Slice<'video', 'start_offset' | 'end_offset' | 'fps' | 'resolution'>
	| Slice<'audio', 'start_offset' | 'end_offset'>
	| Slice<'image', 'resolution'>

const FIELDS: Record<GeminiFileKind, readonly (keyof GeminiFileSlicing)[]> = {
	document: ['content_layers', 'start_page', 'end_page', 'resolution'],
	spreadsheet: ['content_layers', 'sheet_index', 'visible_cells', 'resolution'],
	video: ['content_layers', 'start_offset', 'end_offset', 'fps', 'resolution'],
	audio: ['start_offset', 'end_offset'],
	image: ['resolution'],
}

const SPREADSHEET_TYPES = new Set([
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.ms-excel',
	'application/vnd.oasis.opendocument.spreadsheet',
])
const DOCUMENT_TYPES = new Set([
	'application/pdf',
	'application/msword',
	'application/vnd.ms-powerpoint',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'application/vnd.oasis.opendocument.text',
	'application/vnd.oasis.opendocument.presentation',
])

/** The kind of slicing a media type takes, or null when Gemini cannot slice it. */
export function geminiFileKind(mediaType: string): GeminiFileKind | null {
	const type = (mediaType.split(';')[0] ?? '').trim().toLowerCase()
	if (SPREADSHEET_TYPES.has(type)) return 'spreadsheet'
	if (DOCUMENT_TYPES.has(type)) return 'document'
	const top = type.split('/')[0]
	return top === 'video' || top === 'audio' || top === 'image' ? top : null
}

/** Validates one file's slicing against its media type: the slice to send, or why it cannot apply. */
export function resolveGeminiFileSlicing(options: {
	mediaType: string
	slicing: unknown
}): { ok: true; value: ResolvedGeminiFileSlicing } | { ok: false; problem: string } {
	const fail = (problem: string) => ({ ok: false as const, problem })
	const kind = geminiFileKind(options.mediaType)
	if (!kind) return fail(`${options.mediaType} files cannot be sliced.`)
	const parsed = GeminiFileSlicing.safeParse(options.slicing)
	if (!parsed.success) return fail(z.prettifyError(parsed.error))
	const slicing = parsed.data

	for (const [field, value] of Object.entries(slicing)) {
		if (value !== undefined && !(FIELDS[kind] as readonly string[]).includes(field)) {
			return fail(`${field} does not apply to ${kind} files.`)
		}
	}
	const layers: readonly string[] = GEMINI_CONTENT_LAYERS[kind]
	const wrongLayer = slicing.content_layers?.find((layer) => !layers.includes(layer))
	if (wrongLayer) return fail(`Content layer ${wrongLayer} does not apply to ${kind} files.`)

	const { start_page, end_page, start_offset, end_offset } = slicing
	if (start_page !== undefined && end_page !== undefined && start_page > end_page) {
		return fail('start_page is after end_page.')
	}
	if (
		start_offset !== undefined &&
		end_offset !== undefined &&
		Number.parseFloat(start_offset) > Number.parseFloat(end_offset)
	) {
		return fail('start_offset is after end_offset.')
	}
	// The checks above leave only this kind's fields and layers.
	return { ok: true, value: { kind, slicing } as ResolvedGeminiFileSlicing }
}
