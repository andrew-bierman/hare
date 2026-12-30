import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import reasoningSource from '../src/components/ai-elements/reasoning.tsx?raw'
import {
	AUDIO_PLAYBACK_RATES,
	AudioPlayer,
	AudioPlayerControlBar,
	AudioPlayerPlayButton,
	AudioPlayerSpeedButton,
	nextAudioPlaybackRate,
} from '../src/components/ai-elements/audio-player'
import {
	ConversationDownload,
	messagesToMarkdown,
} from '../src/components/ai-elements/conversation'
import {
	Reasoning,
	ReasoningContent,
	ReasoningTrigger,
} from '../src/components/ai-elements/reasoning'
import {
	Source,
	Sources,
	SourcesContent,
	SourcesTrigger,
	sourceHostname,
} from '../src/components/ai-elements/sources'

describe('Reasoning lazy Streamdown bundle isolation and SSR markup', () => {
	it('has zero static imports of heavy @streamdown plugins in reasoning.tsx', () => {
		expect(reasoningSource).not.toMatch(/from\s+['"]@streamdown\/(?:cjk|code|math|mermaid)['"]/)
		expect(reasoningSource).toContain('useStreamdownPlugins')
	})

	it('renders singular/plural duration and streaming shimmer in ReasoningTrigger', () => {
		const single = renderToStaticMarkup(
			createElement(
				Reasoning,
				{ duration: 1, defaultOpen: false },
				createElement(ReasoningTrigger),
				createElement(ReasoningContent, null, 'step one'),
			),
		)
		expect(single).toContain('Thought for 1 second')

		const streaming = renderToStaticMarkup(
			createElement(
				Reasoning,
				{ isStreaming: true },
				createElement(ReasoningTrigger),
				createElement(ReasoningContent, null, 'working...'),
			),
		)
		expect(streaming).toContain('Thinking...')
	})
})

describe('AudioPlayer playback speed and controls', () => {
	it('cycles playback rates cleanly and renders AudioPlayerSpeedButton', () => {
		expect(AUDIO_PLAYBACK_RATES).toEqual([1, 1.25, 1.5, 2, 0.75])
		expect(nextAudioPlaybackRate(1)).toBe(1.25)
		expect(nextAudioPlaybackRate(2)).toBe(0.75)
		expect(nextAudioPlaybackRate(0.75)).toBe(1)

		const html = renderToStaticMarkup(
			createElement(
				AudioPlayer,
				null,
				createElement(
					AudioPlayerControlBar,
					null,
					createElement(AudioPlayerPlayButton),
					createElement(AudioPlayerSpeedButton),
				),
			),
		)
		expect(html).toContain('aria-label="Play"')
		expect(html).toContain('aria-label="Playback speed 1x"')
		expect(html).toContain('1×')
	})
})

describe('Sources and Conversation accessibility & formatting', () => {
	it('formats hostnames safely and renders singular/plural source labels', () => {
		expect(sourceHostname('https://www.cloudflare.com/docs')).toBe('cloudflare.com')
		expect(sourceHostname('javascript:alert(1)')).toBeNull()
		expect(sourceHostname(undefined)).toBeNull()

		const one = renderToStaticMarkup(
			createElement(
				Sources,
				{ defaultOpen: true },
				createElement(SourcesTrigger, { count: 1 }),
				createElement(
					SourcesContent,
					null,
					createElement(Source, {
						href: 'https://www.cloudflare.com/workers',
						title: 'Workers docs',
					}),
				),
			),
		)
		expect(one).toContain('Used 1 source')
		expect(one).not.toContain('Used 1 sources')
		expect(one).toContain('Workers docs')
		expect(one).toContain('cloudflare.com')
	})

	it('adds accessible label to ConversationDownload and formats messages to Markdown', () => {
		const md = messagesToMarkdown([
			{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] },
			{ id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'Hi there' }] },
		])
		expect(md).toBe('**User:** Hello\n\n**Assistant:** Hi there')

		const html = renderToStaticMarkup(createElement(ConversationDownload, { messages: [] }))
		expect(html).toContain('aria-label="Download conversation as Markdown"')
	})
})
