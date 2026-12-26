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

/// Geometry for the call sheet. Compact keeps the single transcript scroll with controls underneath;
/// wide displays split the transcript and the status/controls into two peer regions.
private enum CallLayoutMetrics {
	static let readableWidth: CGFloat = 700
	/// Below this the span is too narrow for both regions; the compact layout stays.
	static let minimumSplitWidth: CGFloat = 680
	static let sidePanelWidth: CGFloat = 320
}

/// The call in progress: what the agent is doing, the live transcript, mute and end.
private struct CallSheet: View {
	let voice: VoiceSession
	let agentName: String
	@Environment(\.dismiss) private var dismiss
	@State private var scrollPosition = ScrollPosition(idType: String.self)
	/// Set once the measured width crosses the split threshold, so resizing does not update it every step.
	@State private var measuredSplitLayout: Bool?
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	var body: some View {
		NavigationStack {
			Group {
				if usesSplitLayout {
					wideLayout
				} else {
					compactLayout
				}
			}
			.onGeometryChange(for: Bool.self) { geometry in
				geometry.size.width >= CallLayoutMetrics.minimumSplitWidth
			} action: { wide in
				if wide != usesSplitLayout { measuredSplitLayout = wide }
			}
			.navigationTitle(agentName)
		}
		.presentationDetents([.medium, .large])
		.interactiveDismissDisabled(voice.phase != .idle)
		.onDisappear { voice.hangUp() }
	}

	/// Starts from the size class so the first frame picks the right layout, then follows the measured
	/// width because a regular-width sheet can still be too narrow for two peer regions.
	private var usesSplitLayout: Bool {
		if let measuredSplitLayout { return measuredSplitLayout }
		#if os(iOS)
			return sizeClass == .regular
		#else
			return false
		#endif
	}

	/// iPhone and narrow sheets: one scrolling column with the controls in a bottom inset, unchanged.
	private var compactLayout: some View {
		transcriptScroll(includingStatus: true)
			.safeAreaInset(edge: .bottom) {
				controls
					.padding()
					.background(.bar)
			}
	}

	@ViewBuilder
	private var wideLayout: some View {
		#if os(iOS)
			if #available(iOS 27.1, *) {
				CallSplitArrangement(
					transcript: { transcriptScroll(includingStatus: false) },
					sidePanel: { sidePanel }
				)
			} else {
				HStack(spacing: 0) {
					transcriptScroll(includingStatus: false)
					Divider()
					sidePanel
				}
			}
		#else
			HStack(spacing: 0) {
				transcriptScroll(includingStatus: false)
				Divider()
				sidePanel
			}
		#endif
	}

	private var sidePanel: some View {
		VStack(alignment: .leading, spacing: 16) {
			statusRows
			Spacer(minLength: 0)
			controls
		}
		.padding()
		.frame(width: CallLayoutMetrics.sidePanelWidth)
		.frame(maxHeight: .infinity, alignment: .top)
	}

	private func transcriptScroll(includingStatus: Bool) -> some View {
		ScrollView {
			LazyVStack(alignment: .leading, spacing: 12) {
				if includingStatus {
					statusRows
				}
				transcriptRows
			}
			.padding()
			.scrollTargetLayout()
			.frame(maxWidth: CallLayoutMetrics.readableWidth)
			.frame(maxWidth: .infinity)
		}
		.scrollPosition($scrollPosition)
		.onChange(of: voice.transcript.count) { _, _ in
			withAnimation(.easeOut(duration: 0.2)) {
				scrollPosition.scrollTo(edge: .bottom)
			}
		}
		.onChange(of: voice.interim) { _, _ in
			scrollPosition.scrollTo(edge: .bottom)
		}
	}

	@ViewBuilder
	private var statusRows: some View {
		Label {
			Text(statusText)
		} icon: {
			Image(systemName: statusIcon)
				.foregroundStyle(statusTint)
		}
		.font(.headline)

		if let error = voice.errorText {
			Label(error, systemImage: "exclamationmark.triangle.fill")
				.foregroundStyle(.red)
		}
	}

	@ViewBuilder
	private var transcriptRows: some View {
		if voice.transcript.isEmpty, voice.interim == nil {
			Text("Transcript will appear here as you speak.")
				.font(.callout)
				.foregroundStyle(.secondary)
				.padding(.top, 8)
		} else {
			ForEach(voice.transcript) { line in
				VStack(alignment: .leading, spacing: 4) {
					Text(line.role == .user ? "You" : agentName)
						.font(.caption.weight(.semibold))
						.foregroundStyle(line.role == .user ? Color.accentColor : .secondary)
					Text(line.text)
						.textSelection(.enabled)
				}
				.frame(maxWidth: .infinity, alignment: .leading)
				.padding(10)
				.background(.background.secondary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
				.id(line.id)
			}

			if let interim = voice.interim {
				Text(interim)
					.foregroundStyle(.secondary)
					.padding(.horizontal, 4)
					.id("interim")
			}
		}
	}

	private var controls: some View {
		HStack(spacing: 16) {
			if voice.phase == .inCall {
				Button {
					voice.toggleMute()
				} label: {
					Label(voice.isMuted ? "Unmute" : "Mute", systemImage: voice.isMuted ? "mic.slash.fill" : "mic.fill")
						.frame(maxWidth: .infinity)
				}
				.buttonStyle(.bordered)
				.controlSize(.large)
				.tint(voice.isMuted ? .orange : .primary)
			}

			if voice.phase == .idle {
				Button {
					dismiss()
				} label: {
					Label("Close", systemImage: "xmark")
						.frame(maxWidth: .infinity)
				}
				.buttonStyle(.borderedProminent)
				.controlSize(.large)
			} else {
				Button(role: .destructive) {
					voice.hangUp()
				} label: {
					Label("End Call", systemImage: "phone.down.fill")
						.frame(maxWidth: .infinity)
				}
				.buttonStyle(.borderedProminent)
				.controlSize(.large)
				.tint(.red)
			}
		}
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

	private var statusTint: Color {
		switch voice.phase {
		case .idle: .secondary
		case .requestingMicrophone, .connecting: .orange
		case .inCall: voice.isMuted ? .orange : .accentColor
		}
	}
}

#if os(iOS)
	/// iPhone Duo and iPad: the live transcript and the call status/controls are peer regions, so the
	/// system arrangement splits them without either obscuring the other.
	@available(iOS 27.1, *)
	private struct CallSplitArrangement<Transcript: View, SidePanel: View>: View {
		let transcript: Transcript
		let sidePanel: SidePanel

		init(@ViewBuilder transcript: () -> Transcript, @ViewBuilder sidePanel: () -> SidePanel) {
			self.transcript = transcript()
			self.sidePanel = sidePanel()
		}

		var body: some View {
			ArrangementView {
				transcript
			} secondary: {
				sidePanel
			}
			.arrangementViewStyle(.split.axes(.horizontal))
		}
	}
#endif
