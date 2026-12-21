import HareKit
import SwiftUI

/// Calls the agent. The call runs on its own socket to the same agent; spoken turns land in the thread too.
struct CallButton: View {
	let agent: Agent
	@Environment(AppModel.self) private var model
	@State private var voice: VoiceSession?

	var body: some View {
		Button("Call", systemImage: "phone") {
			guard let voice = model.voiceSession(for: agent) else { return }
			self.voice = voice
			Task { await voice.call() }
		}
		.disabled(voice != nil)
		.sheet(item: $voice) { voice in
			CallSheet(voice: voice, agentName: agent.name)
		}
	}
}

/// The call in progress: what the agent is doing, the live transcript, mute and end.
private struct CallSheet: View {
	let voice: VoiceSession
	let agentName: String
	@Environment(\.dismiss) private var dismiss

	var body: some View {
		NavigationStack {
			List {
				Section {
					Label(statusText, systemImage: statusIcon)
					if let error = voice.errorText {
						Label(error, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
					}
				}
				Section("Transcript") {
					ForEach(voice.transcript) { line in
						VStack(alignment: .leading) {
							Text(line.role == .user ? "You" : agentName)
								.font(.caption)
								.foregroundStyle(.secondary)
							Text(line.text)
						}
					}
					if let interim = voice.interim {
						Text(interim)
							.foregroundStyle(.secondary)
					}
				}
			}
			.navigationTitle(agentName)
			.toolbar {
				if voice.phase == .inCall {
					ToolbarItem {
						Button(voice.isMuted ? "Unmute" : "Mute", systemImage: voice.isMuted ? "mic.slash" : "mic") {
							voice.toggleMute()
						}
					}
				}
				ToolbarItem(placement: .cancellationAction) {
					if voice.phase == .idle {
						Button("Close") { dismiss() }
					} else {
						Button("End", systemImage: "phone.down", role: .destructive) { voice.hangUp() }
					}
				}
			}
		}
		.presentationDetents([.medium, .large])
		.interactiveDismissDisabled(voice.phase != .idle)
		.onDisappear { voice.hangUp() }
	}

	private var statusText: String {
		switch voice.phase {
		case .idle: return "Call ended"
		case .requestingMicrophone: return "Allow the microphone…"
		case .connecting: return "Connecting…"
		case .inCall:
			if voice.isMuted { return "Muted" }
			switch voice.status {
			case .speaking: return "\(agentName) is speaking"
			case .thinking: return "Thinking…"
			case .listening, .idle: return "Listening"
			}
		}
	}

	private var statusIcon: String {
		switch voice.phase {
		case .idle: "phone.down"
		case .requestingMicrophone, .connecting: "phone.arrow.up.right"
		case .inCall: voice.isMuted ? "mic.slash" : voice.status == .speaking ? "speaker.wave.2" : "waveform"
		}
	}
}
