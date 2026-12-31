import HareKit
import HareUI
import SwiftUI

/// Calls the agent. The call lives on `AppModel` so dismissing the sheet, switching tabs, folding
/// iPhone Duo, or locking the screen keeps the call running until explicitly ended.
struct CallButton: View {
	let agent: Agent
	var allowBargeIn = false
	@Environment(AppModel.self) private var model

	private var isInActiveCall: Bool {
		model.activeCall?.session.phase != .idle && model.activeCall != nil
	}

	var body: some View {
		if isInActiveCall {
			Button("In Call", systemImage: "phone.fill") {
				model.isCallSheetPresented = true
			}
			.tint(.green)
			.accessibilityHint("Opens the active voice call sheet.")
		} else {
			Button("Call", systemImage: "phone") {
				model.startCall(with: agent, allowBargeIn: allowBargeIn)
			}
			.accessibilityHint("Starts a voice call with \(agent.name).")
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

/// The call in progress: what the agent is doing, the live transcript, mute, interrupt, and end.
struct CallSheet: View {
	let voice: VoiceSession
	let agentName: String
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	@State private var detent = PresentationDetent.large
	@State private var scrollPosition = ScrollPosition(idType: String.self)
	/// Set once the measured width crosses the split threshold, so resizing does not update it every step.
	@State private var measuredSplitLayout: Bool?
	@State private var showsTranscriptExport = false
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
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareMinimizeButton { dismiss() }
				}
				if !voice.transcript.isEmpty {
					ToolbarItem(placement: .primaryAction) {
						Button("Search & Export Transcript", systemImage: "doc.text.magnifyingglass") {
							showsTranscriptExport = true
						}
						.labelStyle(.iconOnly)
						.accessibilityLabel("Search and Export Transcript")
						.accessibilityIdentifier("callTranscriptExportButton")
					}
				}
			}
			.sheet(isPresented: $showsTranscriptExport) {
				NavigationStack {
					ScrollView {
						HareAICallTranscriptionView(
							lines: voice.transcript,
							agentName: agentName,
							title: "\(agentName) Call Transcript"
						)
						.equatable()
						.padding(HareSpacing.lg)
					}
					.navigationTitle("Call Transcript")
					#if os(iOS)
						.navigationBarTitleDisplayMode(.inline)
					#endif
					.toolbar {
						ToolbarItem(placement: .cancellationAction) {
							HareDismissButton { showsTranscriptExport = false }
						}
					}
				}
				#if os(macOS)
					.frame(minWidth: 460, minHeight: 420)
				#endif
			}
			// Keep vertical bar chrome off the transcript.
			.duoDisablesVerticalToolbar()
		}
		.presentationDetents([.medium, .large], selection: $detent)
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

	/// iPhone and narrow sheets: the transcript scrolls above the persona and the call controls, so the
	/// persona never slides under the sheet's header. At accessibility sizes it scrolls with the transcript.
	private var compactLayout: some View {
		let statusScrolls = dynamicTypeSize.isAccessibilitySize
		return transcriptScroll(includingStatus: statusScrolls)
			.safeAreaInset(edge: .bottom) {
				VStack(spacing: HareSpacing.md) {
					if !statusScrolls {
						statusRows(personaSize: 96)
					}
					controls
				}
				.padding()
				.background(.bar)
			}
	}

	@ViewBuilder
	private var wideLayout: some View {
		#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
			if #available(iOS 27.1, *) {
				// Peer transcript and call-controls regions adapt around horizontal or vertical folds automatically.
				ArrangementView {
					transcriptScroll(includingStatus: false)
				} secondary: {
					sidePanelContent
						.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
						.splitArrangementLayoutSize(
							minWidth: 260,
							idealWidth: CallLayoutMetrics.sidePanelWidth,
							minHeight: 160,
							idealHeight: 200
						)
				}
				.arrangementViewStyle(.split)
			} else {
				legacyWideLayout
			}
		#else
			legacyWideLayout
		#endif
	}

	private var legacyWideLayout: some View {
		HStack(spacing: 0) {
			transcriptScroll(includingStatus: false)
			Divider()
			sidePanel
		}
	}

	private var sidePanel: some View {
		sidePanelContent
			.frame(width: CallLayoutMetrics.sidePanelWidth)
			.frame(maxHeight: .infinity, alignment: .top)
	}

	private var sidePanelContent: some View {
		VStack(alignment: .leading, spacing: HareSpacing.lg) {
			statusRows(personaSize: 140)
			Spacer(minLength: 0)
			controls
		}
		.padding(HareSpacing.lg)
	}

	private func transcriptScroll(includingStatus: Bool) -> some View {
		ScrollView {
			LazyVStack(alignment: .leading, spacing: HareSpacing.md) {
				if includingStatus {
					statusRows(personaSize: 96)
				}
				transcriptRows
			}
			.padding(HareSpacing.lg)
			.scrollTargetLayout()
			.frame(maxWidth: CallLayoutMetrics.readableWidth)
			.frame(maxWidth: .infinity)
		}
		.scrollPosition($scrollPosition)
		.onChange(of: voice.transcript.count) { _, _ in
			withAnimation(HareMotion.animation(.easeOut(duration: 0.2), reduceMotion: reduceMotion)) {
				scrollPosition.scrollTo(edge: .bottom)
			}
		}
		.onChange(of: voice.interim) { _, _ in
			scrollPosition.scrollTo(edge: .bottom)
		}
	}

	@ViewBuilder
	private func statusRows(personaSize: CGFloat) -> some View {
		VStack(spacing: HareSpacing.sm) {
			AgentPersonaView(
				agentID: app.activeCall?.agent.id ?? agentName, state: personaState, size: personaSize, animated: true,
				label: agentName)
			Text(statusText)
				.font(HareTypography.headline)
		}
		.frame(maxWidth: .infinity)
		.accessibilityElement(children: .combine)

		if let error = voice.errorText {
			HareInlineErrorView(error)
		}
	}

	@ViewBuilder
	private var transcriptRows: some View {
		if voice.transcript.isEmpty, voice.interim == nil {
			Text("Transcript will appear here as you speak.")
				.font(HareTypography.callout)
				.foregroundStyle(.secondary)
				.padding(.top, HareSpacing.sm)
		} else {
			ForEach(voice.transcript) { line in
				CallTranscriptRow(line: line, agentName: agentName)
					.equatable()
					.id(line.id)
			}

			if let interim = voice.interim {
				Text(interim)
					.foregroundStyle(.secondary)
					.padding(.horizontal, HareSpacing.xs)
					.id("interim")
			}
		}
	}

	private var controls: some View {
		HareGlassContainer(spacing: HareSpacing.md) {
			HStack(spacing: HareSpacing.md) {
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
					.accessibilityHint("Toggles your microphone during the call.")
					.accessibilityIdentifier("callMuteButton")

					if voice.isAgentSpeaking {
						Button {
							voice.interrupt()
						} label: {
							Label("Interrupt", systemImage: "hand.raised.fill")
								.frame(maxWidth: .infinity)
						}
						.buttonStyle(.bordered)
						.controlSize(.large)
						.accessibilityHint("Stops the agent from speaking so you can talk.")
						.accessibilityIdentifier("callInterruptButton")
					}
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
					.accessibilityHint("Ends the active voice call.")
					.accessibilityIdentifier("callEndButton")
				}
			}
		}
		.labelStyle(CallControlLabelStyle())
		.hareSensoryFeedback(.selection, trigger: voice.isMuted)
		.hareSensoryFeedback(.impact, trigger: voice.phase)
	}

	private var personaState: PersonaState {
		switch voice.phase {
		case .idle:
			.asleep
		case .requestingMicrophone, .connecting:
			.thinking
		case .inCall:
			if voice.isMuted {
				.asleep
			} else {
				switch voice.status {
				case .speaking: .speaking
				case .thinking: .thinking
				case .listening: .listening
				case .idle: .idle
				}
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
}

/// Icon over title, so three controls fit across a phone without breaking a word.
private struct CallControlLabelStyle: LabelStyle {
	func makeBody(configuration: Configuration) -> some View {
		VStack(spacing: HareSpacing.xs) {
			configuration.icon
			configuration.title
				.lineLimit(1)
				.minimumScaleFactor(0.8)
		}
	}
}

private struct CallTranscriptRow: View, Equatable {
	let line: VoiceSession.Line
	let agentName: String

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.line == rhs.line && lhs.agentName == rhs.agentName
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			Text(line.role == .user ? "You" : agentName)
				.font(HareTypography.caption.weight(.semibold))
				.foregroundStyle(line.role == .user ? HareColors.accent : .secondary)
			Text(line.text)
				.textSelection(.enabled)
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.padding(HareSpacing.md)
		.hareSurface(.regular, cornerRadius: HareRadius.md)
	}
}
