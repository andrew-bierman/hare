import { describe, expect, it } from 'vitest'
import { geminiFileKind, resolveGeminiFileSlicing } from './google-file-slicing'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

describe('geminiFileKind', () => {
	it.each([
		['application/pdf', 'document'],
		['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document'],
		[XLSX, 'spreadsheet'],
		['Video/MP4; codecs=avc1', 'video'],
		['audio/mpeg', 'audio'],
		['image/png', 'image'],
		['text/plain', null],
		['application/zip', null],
	])('should read %s as %s', (mediaType, kind) => {
		expect(geminiFileKind(mediaType)).toBe(kind)
	})
})

describe('resolveGeminiFileSlicing', () => {
	it.each([
		[
			'document',
			'application/pdf',
			{ content_layers: ['page_text'], start_page: 2, end_page: 2, resolution: 'high' },
		],
		[
			'spreadsheet',
			XLSX,
			{ content_layers: ['data', 'formulas', 'visual'], sheet_index: 1, visible_cells: 'A1:H50' },
		],
		[
			'video',
			'video/mp4',
			{
				content_layers: ['frames', 'audio', 'transcript'],
				start_offset: '9s',
				end_offset: '10.5s',
				fps: 0.5,
				resolution: 'low',
			},
		],
		['audio', 'audio/mpeg', { start_offset: '60s', end_offset: '150s' }],
		['image', 'image/png', { resolution: 'medium' }],
	])('should accept every control a %s takes', (kind, mediaType, slicing) => {
		expect(resolveGeminiFileSlicing({ mediaType, slicing })).toEqual({
			ok: true,
			value: { kind, slicing },
		})
	})

	it.each([
		['a page range on a video', 'video/mp4', { start_page: 1 }, 'start_page does not apply'],
		['a sheet on a PDF', 'application/pdf', { sheet_index: 1 }, 'sheet_index does not apply'],
		['fps on audio', 'audio/mpeg', { fps: 1 }, 'fps does not apply'],
		['layers on an image', 'image/png', { content_layers: ['frames'] }, 'content_layers does not'],
		["another kind's layer", XLSX, { content_layers: ['page_text'] }, 'layer page_text does not'],
		['reversed pages', 'application/pdf', { start_page: 3, end_page: 2 }, 'after end_page'],
		[
			'reversed offsets',
			'audio/mpeg',
			{ start_offset: '10s', end_offset: '9s' },
			'after end_offset',
		],
		['page zero', 'application/pdf', { start_page: 0 }, 'start_page'],
		['an offset without a unit', 'audio/mpeg', { start_offset: '10' }, 'start_offset'],
		['fps above 24', 'video/mp4', { fps: 25 }, 'fps'],
		['a malformed cell range', XLSX, { visible_cells: 'Sheet1!A1' }, 'visible_cells'],
		['no layers', 'application/pdf', { content_layers: [] }, 'content_layers'],
		['an unknown field', 'application/pdf', { pages: 1 }, 'pages'],
		['a file type Gemini cannot slice', 'text/plain', { start_page: 1 }, 'cannot be sliced'],
	])('should reject %s', (_name, mediaType, slicing, problem) => {
		expect(resolveGeminiFileSlicing({ mediaType, slicing })).toEqual({
			ok: false,
			problem: expect.stringContaining(problem),
		})
	})
})
