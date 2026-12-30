import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ThreadSearchDialog } from '../src/components/thread-search-dialog'
import threadSearchDialogSrc from '../src/components/thread-search-dialog.tsx?raw'
import { CallDock, VoiceCallProvider } from '../src/components/voice-call'
import voiceCallSrc from '../src/components/voice-call.tsx?raw'
import voiceCallControlsSrc from '../src/components/voice-call-controls.tsx?raw'

describe('lazy voice call & thread search chunk isolation', () => {
	it('keeps VoiceCallProvider off eager agents/voice/react imports and preloads chunks on startCall', () => {
		expect(voiceCallSrc).not.toContain("from 'agents/voice/react'")
		expect(voiceCallSrc).not.toContain("from '@hare/data/connect'")
		expect(voiceCallSrc).toContain("import('./voice-call-socket-bridge')")
		expect(voiceCallSrc).toContain('void loadVoiceSocketBridge()')
		expect(voiceCallSrc).toContain('void loadVoiceCallLiveUi()')
	})

	it('keeps root-reachable voice-call-controls off eager Persona, MicSelector, and @/lib/hare-chat imports', () => {
		expect(voiceCallControlsSrc).not.toContain('@/components/ai-elements/persona')
		expect(voiceCallControlsSrc).not.toContain('@/components/ai-elements/mic-selector')
		expect(voiceCallControlsSrc).not.toContain("from '@/lib/hare-chat'")
		expect(voiceCallControlsSrc).toContain("import('./voice-call-live-ui')")
		expect(voiceCallControlsSrc).toContain("import('./voice-call-chat-button')")
	})

	it('lazy-loads ThreadSearchModal only once opened', () => {
		expect(threadSearchDialogSrc).not.toContain("from '@/components/ui/dialog'")
		expect(threadSearchDialogSrc).not.toContain("from 'usehooks-ts'")
		expect(threadSearchDialogSrc).not.toContain("from '@/lib/hare-chat'")
		expect(threadSearchDialogSrc).toContain("import('./thread-search-modal')")
	})

	it('renders idle CallDock and closed ThreadSearchDialog synchronously without suspending', () => {
		const html = renderToStaticMarkup(
			createElement(
				VoiceCallProvider,
				null,
				createElement(CallDock, { agentId: 'agent-1', agentName: 'Alpha' }),
				createElement(ThreadSearchDialog, {
					agentName: 'Alpha',
					open: false,
					onOpenChange: () => {},
				}),
				createElement('span', null, 'ready'),
			),
		)
		expect(html).toBe('<span>ready</span>')
	})
})
