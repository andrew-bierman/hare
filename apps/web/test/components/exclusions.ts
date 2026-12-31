// Component files that get no overflow fixture, each with the reason. Prefer a fixture.
export const EXCLUDED: Record<string, string> = {
	'agent-setup-layout.tsx':
		'Pure layout wrapper; its configure and chat panes are measured separately.',
	'ai-elements/persona.tsx': 'Purely visual.',
	'ai-elements/shimmer.tsx': 'Only animates fixed strings.',
	'ai-elements/speech-input.tsx': 'An icon button.',
	'ai-elements/transcription.tsx': 'No caller in the app.',
	'ai-elements/voice-selector.tsx': 'No caller in the app.',
	'local-time.tsx': 'A bare inline <time>; its containers are measured.',
	'ui/button-group.tsx': 'Holds fixed controls only; measured inside ai-elements/audio-player.',
	'ui/collapsible.tsx': 'Unstyled wrapper.',
	'ui/hover-card.tsx': 'Wrapper; its content is measured in inline-citation and context.',
	'ui/kbd.tsx': 'Only fixed keys.',
	'ui/label.tsx': 'Only fixed text.',
	'ui/progress.tsx': 'No data slot.',
	'ui/resizable.tsx': 'Unstyled wrapper.',
	'ui/scroll-area.tsx': 'Wrapper; measured inside agent-inspector and ai-elements/queue.',
	'ui/separator.tsx': 'No data slot.',
	'ui/skeleton.tsx': 'No data slot.',
	'ui/spinner.tsx': 'No data slot.',
	'ui/switch.tsx': 'No data slot.',
	'ui/tooltip.tsx': 'Only fixed text.',
}
