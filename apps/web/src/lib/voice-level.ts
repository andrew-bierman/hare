// The microphone level during a call, outside React: it changes many times a second and only the
// persona's size follows it.
let level = 0
const listeners = new Set<(level: number) => void>()

export function setVoiceLevel(next: number) {
	if (next === level) return
	level = next
	for (const listener of listeners) listener(level)
}

export function subscribeVoiceLevel(listener: (level: number) => void) {
	listeners.add(listener)
	listener(level)
	return () => {
		listeners.delete(listener)
	}
}
