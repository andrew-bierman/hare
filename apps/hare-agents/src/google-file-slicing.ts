// Per-file slicing for `google/*` models: a file part, or a file in a tool result, says which pages,
// cells, seconds or layers Gemini reads in `providerOptions.google.file_slicing`.
import type { GoogleFilePartOptions } from '@ai-sdk/google'
import type { LanguageModelV4Prompt, SharedV4ProviderOptions } from '@ai-sdk/provider'
import {
	GEMINI_FILE_SLICING_KEY,
	type ResolvedGeminiFileSlicing,
	resolveGeminiFileSlicing,
} from '@hare/definition'
import type { LanguageModelMiddleware } from 'ai'

const upper = <T extends string>(layers: readonly T[] | undefined) =>
	layers?.map((layer) => layer.toUpperCase() as Uppercase<T>)

/** Drops unset fields, and the whole group when nothing in it is set. */
function group<T extends Record<string, unknown>>(fields: T): T | undefined {
	const set = Object.entries(fields).filter(([, value]) => value !== undefined)
	return set.length > 0 ? (Object.fromEntries(set) as T) : undefined
}

/** The Google provider's per-file options for a validated slice. */
export function googleFilePartOptions(resolved: ResolvedGeminiFileSlicing): GoogleFilePartOptions {
	const { kind, slicing } = resolved
	const options: GoogleFilePartOptions = {}
	if (kind !== 'audio' && slicing.resolution) {
		const level = slicing.resolution.toUpperCase() as Uppercase<typeof slicing.resolution>
		options.mediaResolution = { level: `MEDIA_RESOLUTION_${level}` }
	}
	switch (kind) {
		case 'document': {
			const documentMetadata = group({
				startPage: slicing.start_page,
				endPage: slicing.end_page,
				contentLayers: upper(slicing.content_layers),
			})
			return { ...options, ...(documentMetadata && { documentMetadata }) }
		}
		case 'spreadsheet': {
			const spreadsheetMetadata = group({
				sheetIndex: slicing.sheet_index,
				visibleCells: slicing.visible_cells,
				contentLayers: upper(slicing.content_layers),
			})
			return { ...options, ...(spreadsheetMetadata && { spreadsheetMetadata }) }
		}
		case 'video': {
			const videoMetadata = group({
				startOffset: slicing.start_offset,
				endOffset: slicing.end_offset,
				fps: slicing.fps,
				contentLayers: upper(slicing.content_layers),
			})
			// Gemini takes these controls only in static mode.
			return { ...options, ...(videoMetadata && { mediaProcessing: 'STATIC', videoMetadata }) }
		}
		case 'audio': {
			const audioMetadata = group({
				startOffset: slicing.start_offset,
				endOffset: slicing.end_offset,
			})
			return audioMetadata ? { audioMetadata } : {}
		}
		case 'image':
			return options
	}
}

function sliceFile<T extends { mediaType: string; providerOptions?: SharedV4ProviderOptions }>(
	part: T,
): T {
	const google = part.providerOptions?.google
	if (!google || !(GEMINI_FILE_SLICING_KEY in google)) return part
	const { [GEMINI_FILE_SLICING_KEY]: slicing, ...native } = google
	const resolved = resolveGeminiFileSlicing({ mediaType: part.mediaType, slicing })
	// The part is stored in the thread, so failing here would fail every later turn: send the whole file.
	if (!resolved.ok) console.warn(`[hare] ignored Gemini file slicing: ${resolved.problem}`)
	const sliced = resolved.ok ? googleFilePartOptions(resolved.value) : {}
	return {
		...part,
		providerOptions: { ...part.providerOptions, google: { ...sliced, ...native } },
	}
}

/** Applies slicing to a prompt's user files and to the files in its tool results. */
export function applyGeminiFileSlicing(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
	return prompt.map((message) => {
		if (message.role === 'user') {
			return {
				...message,
				content: message.content.map((part) => (part.type === 'file' ? sliceFile(part) : part)),
			}
		}
		if (message.role === 'tool') {
			return {
				...message,
				content: message.content.map((part) =>
					part.type === 'tool-result' && part.output.type === 'content'
						? {
								...part,
								output: {
									...part.output,
									value: part.output.value.map((item) =>
										item.type === 'file' ? sliceFile(item) : item,
									),
								},
							}
						: part,
				),
			}
		}
		return message
	})
}

/** Slices files for one `google/*` model leg. */
export const geminiFileSlicingMiddleware: LanguageModelMiddleware = {
	transformParams: async ({ params }) => ({
		...params,
		prompt: applyGeminiFileSlicing(params.prompt),
	}),
}
