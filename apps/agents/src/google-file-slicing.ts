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
	let out: Record<string, unknown> | undefined
	for (const key in fields) {
		if (!Object.hasOwn(fields, key)) continue
		const value = fields[key]
		if (value === undefined) continue
		out ??= {}
		out[key] = value
	}
	return out as T | undefined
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

/** Applies slicing to a prompt's user files and to the files in its tool results, preserving references when unchanged. */
export function applyGeminiFileSlicing(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
	let nextPrompt: LanguageModelV4Prompt | null = null
	for (let i = 0; i < prompt.length; i++) {
		const message = prompt[i]
		let nextMessage = message
		if (message.role === 'user') {
			let nextContent: typeof message.content | null = null
			for (let j = 0; j < message.content.length; j++) {
				const part = message.content[j]
				if (part.type !== 'file') continue
				const sliced = sliceFile(part)
				if (sliced !== part) {
					nextContent ??= [...message.content]
					nextContent[j] = sliced
				}
			}
			if (nextContent) nextMessage = { ...message, content: nextContent }
		} else if (message.role === 'tool') {
			let nextContent: typeof message.content | null = null
			for (let j = 0; j < message.content.length; j++) {
				const part = message.content[j]
				if (part.type !== 'tool-result' || part.output.type !== 'content') continue
				let nextItems: typeof part.output.value | null = null
				for (let k = 0; k < part.output.value.length; k++) {
					const item = part.output.value[k]
					if (item.type !== 'file') continue
					const sliced = sliceFile(item)
					if (sliced !== item) {
						nextItems ??= [...part.output.value]
						nextItems[k] = sliced
					}
				}
				if (nextItems) {
					nextContent ??= [...message.content]
					nextContent[j] = {
						...part,
						output: { ...part.output, value: nextItems },
					}
				}
			}
			if (nextContent) nextMessage = { ...message, content: nextContent }
		}
		if (nextMessage !== message) {
			nextPrompt ??= [...prompt]
			nextPrompt[i] = nextMessage
		}
	}
	return nextPrompt ?? prompt
}

/** Slices files for one `google/*` model leg. */
export const geminiFileSlicingMiddleware: LanguageModelMiddleware = {
	transformParams: ({ params }) => {
		try {
			const prompt = applyGeminiFileSlicing(params.prompt)
			return Promise.resolve(prompt === params.prompt ? params : { ...params, prompt })
		} catch (error) {
			return Promise.reject(error instanceof Error ? error : new Error(String(error)))
		}
	},
}
