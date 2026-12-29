import Accessibility
import HareKit
import HareUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Layout measures for chat. The transcript keeps a readable line length on wide displays, and
/// activity cards reflow into two columns when the display offers room for both.
private enum ChatLayoutMetrics {
	static let readableWidth: CGFloat = 700
	static let cardSpacing: CGFloat = HareSpacing.xs
	static let minimumCardColumnWidth: CGFloat = 260
}

/// The thread with an agent: messages rendered from `UIMessage` parts, streaming, send while busy with
/// queued messages, stop, retry, copy, timestamps and the history pager. Stock SwiftUI only.
struct ChatView: View {
	let agent: Agent
	@Environment(AppModel.self) private var model
	@State private var session: ChatSession?
	@State private var noOrganization = false
	/// Debug screenshots: `-HareShowSettings YES` opens the settings inspector.
	@State private var showsSettings = UserDefaults.standard.bool(forKey: "HareShowSettings")
	/// Only gates first use, and stays set once the member agrees.
	@AppStorage(AIDataSharingConsent.acknowledgedKey) private var aiConsentAcknowledged = false
	@State private var showsAIConsent = false
	@State private var didOfferAIConsent = false

	var body: some View {
		#if os(iOS)
			// Use a sheet on iOS: `ChatView` is pushed onto a `NavigationStack` on both compact and
			// regular widths, and attaching `.inspector` on a pushed screen can break navigation pushes.
			consentPresentingContent
				.sheet(isPresented: $showsSettings) {
					AgentSettingsView(agent: agent, session: session) { showsSettings = false }
				}
		#else
			consentPresentingContent
				.inspector(isPresented: $showsSettings) {
					AgentSettingsView(agent: agent, session: session) { showsSettings = false }
						.inspectorColumnWidth(min: 280, ideal: 340, max: 520)
				}
		#endif
	}

	private var consentPresentingContent: some View {
		chatContent
			#if os(macOS)
				// Open settings must not squeeze the message field shut.
				.frame(minWidth: 240)
			#endif
			.sheet(isPresented: $showsAIConsent) {
				AIDataSharingConsentSheet(
					privacyURL: model.webURL.appending(path: "privacy"),
					onAccept: {
						aiConsentAcknowledged = true
						showsAIConsent = false
					},
					onDecline: { showsAIConsent = false }
				)
			}
	}

	private var chatContent: some View {
		Group {
			if let session {
				ChatThread(
					session: session, agent: agent, aiConsentAcknowledged: aiConsentAcknowledged,
					onReviewConsent: { showsAIConsent = true }
				)
				.id(agent.id)
			} else if noOrganization {
				ContentUnavailableView(
					"No Organization Selected", systemImage: "building.2",
					description: Text("Select an organization to open this agent.")
				)
			} else {
				HareSkeletonPlaceholder(isLoading: true) {
					VStack(alignment: .leading, spacing: HareSpacing.md) {
						RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
							.fill(HareColors.secondaryBackground)
							.frame(height: 52)
						RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
							.fill(HareColors.secondaryBackground)
							.frame(height: 84)
					}
					.padding(HareSpacing.lg)
					.frame(maxWidth: ChatLayoutMetrics.readableWidth)
				}
				.frame(maxWidth: .infinity, maxHeight: .infinity)
				.accessibilityLabel("Loading conversation")
			}
		}
		.navigationTitle(agent.name)
		#if os(iOS)
			.navigationBarTitleDisplayMode(.inline)
		#endif
		.toolbar {
			PinnedTrailingToolbarItem {
				Button("Settings", systemImage: "gearshape") { showsSettings.toggle() }
					.keyboardShortcut("i", modifiers: [.command, .option])
					.help("Agent Settings")
			}
		}
		// Inside a conversation, active actions (Settings, Call, attention states) outrank tab switching.
		.duoPrefersToolbarItemsInVerticalBar()
		.task(id: agent.id) {
			let session = model.chatSession(for: agent)
			if let session {
				noOrganization = false
				self.session = session
				offerAIConsentIfNeeded()
				await session.run()
			} else {
				noOrganization = true
			}
		}
	}

	/// Offers the first-use AI data-sharing notice before anything can be sent.
	private func offerAIConsentIfNeeded() {
		guard !aiConsentAcknowledged, !didOfferAIConsent else { return }
		didOfferAIConsent = true
		showsAIConsent = true
	}
}

/// First-use consent before chat messages or voice audio go to third-party AI providers.
private struct AIDataSharingConsentSheet: View {
	let privacyURL: URL
	let onAccept: () -> Void
	let onDecline: () -> Void

	var body: some View {
		NavigationStack {
			List {
				Section {
					Text(AIDataSharingConsent.disclosure)
					Text(AIDataSharingConsent.providerTerms)
						.foregroundStyle(.secondary)
					Link("Privacy Policy", destination: privacyURL)
				} footer: {
					Text("Chat sending and voice calls stay off until you explicitly agree.")
				}
				Section {
					Button("Agree and Continue") { onAccept() }
						.buttonStyle(.borderedProminent)
					Button("Not Now", role: .cancel) { onDecline() }
				}
			}
			.navigationTitle("AI Data Sharing")
		}
		#if os(iOS)
			.presentationDetents([.medium, .large])
		#endif
	}
}

private struct ChatThread: View {
	private static let bottomAnchorID = "hare-chat-bottom-anchor"
	@Bindable var session: ChatSession
	let agent: Agent
	let aiConsentAcknowledged: Bool
	let onReviewConsent: () -> Void
	@Environment(AppModel.self) private var model
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@ScaledMetric(relativeTo: .body) private var jumpButtonSize: CGFloat = 36
	@State private var showsConnectedApps = false
	@State private var showsElicitations = false
	@State private var speechReader = SpeechReader()
	@State private var replyCompletedTrigger = 0
	/// Whether the thread keeps up with the reply: on at the bottom, off once the member scrolls up.
	@State private var scrollPolicy = ChatScrollController()
	@State private var scrollPosition = ScrollPosition(idType: String.self)
	private var agentName: String { agent.name }

	private var bottomAccessoryKey: String {
		"\(session.errorText ?? "")|\(session.notice ?? "")|\(session.elicitations.map(\.id).joined(separator: ","))"
	}

	private var connectedAppsTitle: String {
		let count = session.mcpServersNeedingActionCount
		return count == 1 ? "1 Connected App Needs You" : "\(count) Connected Apps Need You"
	}

	private var elicitationsTitle: String {
		let count = session.elicitations.count
		return count == 1 ? "1 App Question" : "\(count) App Questions"
	}

	private var personaState: PersonaState {
		switch session.status {
		case .connecting, .reconnecting:
			.thinking
		case .connected:
			if session.streaming != nil {
				.speaking
			} else if session.isBusy {
				.thinking
			} else {
				.idle
			}
		}
	}

	private func scrollToBottomWithoutAnimation(_ action: () -> Void) {
		var transaction = Transaction()
		transaction.disablesAnimations = true
		withTransaction(transaction, action)
	}

	var body: some View {
		let shown = session.shown
		let latestID = session.latestID
		let failedID = session.failedMessageID
		// Concrete opaque container so `.safeAreaInset` (Composer), `.toolbar`, and `.sheet` stay
		// attached to a stable host view and never flash the underlying window when `shown` updates.
		ZStack {
			if shown.isEmpty {
				Color.clear
					.frame(maxWidth: .infinity, maxHeight: .infinity)
					.overlay {
						if !aiConsentAcknowledged {
							ContentUnavailableView {
								Label("Chat and Voice Are Off", systemImage: "hand.raised")
							} description: {
								Text("Agree to AI data sharing to send messages or start calls.")
							} actions: {
								Button("Review", action: onReviewConsent)
							}
						} else if !session.isBusy, let error = session.errorText {
							// With no message there is nothing to retry.
							ContentUnavailableView(
								"The Reply Failed", systemImage: "exclamationmark.triangle",
								description: Text("\(error)\nType a message below to try again.")
							)
						} else if session.status == .connected, session.hasThread, !session.isBusy {
							ContentUnavailableView(
								"Start Talking to \(agentName)", systemImage: "bubble.left.and.text.bubble.right",
								description: Text("Type a message below.")
							)
						} else if session.status != .connected, let error = session.connectionError {
							ContentUnavailableView(
								"Can't Reach the Agent", systemImage: "wifi.exclamationmark",
								description: Text("\(error)\nRetrying…")
							)
						} else if !session.isBusy {
							HareSkeletonPlaceholder(isLoading: true) {
								VStack(spacing: HareSpacing.md) {
									RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
										.fill(HareColors.secondaryBackground)
										.frame(height: 56)
									Text(session.status == .connected ? "Loading Conversation…" : "Connecting…")
										.font(HareTypography.subheadline)
										.foregroundStyle(HareColors.secondaryLabel)
								}
								.padding(HareSpacing.lg)
								.frame(maxWidth: ChatLayoutMetrics.readableWidth)
							}
							.frame(maxWidth: .infinity, maxHeight: .infinity)
						}
					}
			} else {
				// Mount the ScrollView only once messages exist so `.defaultScrollAnchor(.bottom, for: .initialOffset)`
				// starts LazyVStack layout from the bottom message instead of burning initial offset on an empty list.
				ScrollViewReader { proxy in
					ScrollView {
						LazyVStack(spacing: 12) {
							if session.hasOlder {
								Button {
									Task { await session.loadOlder() }
								} label: {
									if session.isLoadingOlder {
										HStack(spacing: 6) {
											ProgressView().controlSize(.small)
											Text("Loading Earlier Messages…")
										}
									} else {
										Text("Load Earlier Messages")
									}
								}
								.buttonStyle(.borderless)
								.font(.caption)
								.foregroundStyle(.secondary)
								.disabled(session.isLoadingOlder)
								.padding(.top, 8)
								.onAppear {
									if session.hasThread, !session.isLoadingOlder, scrollPolicy.shouldAutoLoadOlder {
										Task { await session.loadOlder() }
									}
								}
							} else {
								Text("Start of the conversation")
									.font(.caption)
									.foregroundStyle(.secondary)
									.padding(.top, 8)
							}
							if let error = session.historyError {
								HareInlineErrorView(error)
							}

							ForEach(shown) { message in
								MessageRow(
									message: message,
									time: session.times[message.id],
									queued: session.queuedIDs.contains(message.id),
									streaming: session.streaming?.id == message.id,
									failure: message.id == failedID ? session.errorText : nil,
									retry: message.id == latestID
										? RetryAction(isEnabled: session.canRetry && aiConsentAcknowledged) { Task { await session.retry() } }
										: nil,
									speechReader: speechReader,
									onCancel: { Task { try? await session.cancelQueued(message.id) } },
									onSteer: { Task { await session.steerQueued(message.id) } },
									onReport: { try await model.reportMessage(conversationId: agent.id, messageId: message.id) }
								)
								.id(message.id)
							}

							if session.isBusy, session.streaming == nil {
								ChatThinkingRow(isWorking: shown.last?.role == .assistant)
							}

							if let notice = session.notice {
								Label(notice, systemImage: "exclamationmark.circle")
									.font(.callout)
									.foregroundStyle(.secondary)
									.frame(maxWidth: .infinity, alignment: .leading)
							}
							if let firstPrompt = session.elicitations.first {
								HStack(spacing: 10) {
									Label {
										VStack(alignment: .leading, spacing: 2) {
											Text("\(firstPrompt.server) is asking")
												.font(.subheadline.weight(.medium))
											Text(firstPrompt.message)
												.font(.caption)
												.foregroundStyle(.secondary)
												.lineLimit(2)
										}
									} icon: {
										Image(systemName: "questionmark.bubble")
											.foregroundStyle(.orange)
									}
									Spacer(minLength: 8)
									Button("Respond", systemImage: "arrow.up.forward.square") {
										showsElicitations = true
									}
									.buttonStyle(.borderedProminent)
									.controlSize(.small)
								}
								.padding(HareSpacing.sm)
								.hareSurface(.regular, cornerRadius: HareRadius.md)
								.overlay(
									RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
										.strokeBorder(HareColors.warning.opacity(0.35))
								)
								.accessibilityElement(children: .contain)
								.accessibilityIdentifier("elicitationInlinePrompt")
							}
							if !aiConsentAcknowledged {
								HStack {
									Label("Chat and Voice Are Off", systemImage: "hand.raised")
										.foregroundStyle(.secondary)
									Spacer()
									Button("Review", action: onReviewConsent)
								}
								.font(.callout)
							}
							Color.clear
								.frame(height: 1)
								.id(Self.bottomAnchorID)
						}
						.padding(.horizontal)
						.padding(.bottom, 12)
						// Only once scrolled up, to hold the place while earlier messages load above. With scroll
						// targets on, an iPad draws a short thread blank after a send. A drag alone ends following,
						// and a short thread is always near the bottom, so both are checked.
						.scrollTargetLayout(isEnabled: scrollPolicy.scrollTargetsEnabled)
						.frame(maxWidth: ChatLayoutMetrics.readableWidth)
						.frame(maxWidth: .infinity)
					}
					.defaultScrollAnchor(.bottom, for: .initialOffset)
					.scrollPosition($scrollPosition)
					.scrollDismissesKeyboard(.interactively)
					.onScrollPhaseChange { _, phase, _ in
						scrollPolicy.scrollPhaseChanged(
							isUserScrolling: phase == .tracking || phase == .interacting || phase == .decelerating)
					}
					.onScrollGeometryChange(for: ChatScrollMetrics.self) { geometry in
						ChatScrollMetrics(
							contentHeight: Double(geometry.contentSize.height),
							visibleMaxY: Double(geometry.visibleRect.maxY),
							visibleHeight: Double(geometry.visibleRect.height)
						)
					} action: { old, new in
						if scrollPolicy.geometryChanged(from: old, to: new, hasMessages: !shown.isEmpty) {
							Task { @MainActor in
								if scrollPolicy.following, !scrollPolicy.isUserScrolling {
									scrollToBottomWithoutAnimation {
										proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
									}
								}
							}
						}
					}
					.onChange(of: session.streaming) { _, reply in
						if scrollPolicy.following, reply != nil, scrollPolicy.isBelowBottom {
							scrollToBottomWithoutAnimation {
								proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
							}
						}
					}
					.onChange(of: shown.last?.id, initial: true) { previous, id in
						let wasFollowing = scrollPolicy.following
						if scrollPolicy.latestMessageChanged(
							previousID: previous, newID: id, isUserMessage: shown.last?.role == .user
						), (previous == nil && shown.count > 1) || !wasFollowing || scrollPolicy.isBelowBottom {
							scrollToBottomWithoutAnimation {
								proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
							}
						}
					}
					// A failure or notice appears below the last message, so keep it in view too.
					.onChange(of: bottomAccessoryKey) { _, _ in
						let hasAccessory = session.errorText != nil || session.notice != nil || !session.elicitations.isEmpty
						if scrollPolicy.following, hasAccessory {
							scrollToBottomWithoutAnimation {
								proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
							}
						}
					}
					.overlay(alignment: .bottomTrailing) {
						Group {
							if !scrollPolicy.isNearBottom {
								Button {
									scrollPolicy.jumpToBottom()
									withAnimation(HareMotion.animation(HareMotion.snappy, reduceMotion: reduceMotion)) {
										proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
									}
								} label: {
									Image(systemName: "arrow.down")
										.font(.body.weight(.semibold))
										.frame(width: jumpButtonSize, height: jumpButtonSize)
								}
								.buttonStyle(.plain)
								.hareGlassSurface(cornerRadius: HareRadius.pill, interactive: true)
								.shadow(radius: 4, y: 2)
								.padding()
								.accessibilityLabel("Jump to bottom")
								.accessibilityHint("Scrolls to the latest message")
								.transition(.scale.combined(with: .opacity))
							}
						}
						.animation(HareMotion.animation(.easeInOut(duration: 0.18), reduceMotion: reduceMotion), value: scrollPolicy.isNearBottom)
					}
				}
			}
		}
		.background(.background, ignoresSafeAreaEdges: .all)
		.safeAreaInset(edge: .bottom) {
			VStack(spacing: 6) {
				if speechReader.speakingMessageID != nil {
					ReadAloudBar { speechReader.stop() }
						.padding(.horizontal)
				}
				Composer(session: session, aiConsentAcknowledged: aiConsentAcknowledged)
					.environment(\.skillAutocompleteAgentID, agent.id)
			}
			.frame(maxWidth: ChatLayoutMetrics.readableWidth)
			.frame(maxWidth: .infinity)
		}
		.onDisappear { speechReader.stop() }
		.onChange(of: session.streaming?.id) { oldID, newID in
			if oldID != nil, newID == nil {
				replyCompletedTrigger += 1
			}
		}
		.hareSensoryFeedback(.success, trigger: replyCompletedTrigger)
		.task(id: session.hasUnfinishedSubAgentMcpServers) {
			await session.refreshSubAgentMcpServersWithBackoff()
		}
		.modifier(ChatAnnouncements(session: session, agentName: agentName))
		.environment(session)
		.sheet(isPresented: $showsConnectedApps) {
			ConnectedAppsView(session: session)
		}
		.sheet(isPresented: $showsElicitations) {
			ElicitationSheetView(session: session)
		}
		.toolbar {
			ToolbarItem(placement: .principal) {
				HStack(spacing: HareSpacing.sm) {
					PersonaView(state: personaState, size: 22)
						.accessibilityHidden(true)
					Text(agentName)
						.font(HareTypography.headline)
						.lineLimit(1)
				}
			}
			if session.status != .connected {
				ToolbarItem {
					if session.status == .reconnecting {
						Label("Reconnecting", systemImage: "wifi.exclamationmark")
							.help("Reconnecting. You can keep typing.")
					} else {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Connecting")
					}
				}
				.duoVisibilityPriority(.high)
			}
			if !session.elicitations.isEmpty {
				ToolbarItem {
					Button(elicitationsTitle, systemImage: "questionmark.bubble") {
						showsElicitations = true
					}
					.help(elicitationsTitle)
					.accessibilityIdentifier("elicitationsToolbarButton")
				}
				.duoVisibilityPriority(.high)
			}
			if session.mcpServersNeedingActionCount > 0 {
				ToolbarItem {
					Button(connectedAppsTitle, systemImage: "powerplug") { showsConnectedApps = true }
						.help(connectedAppsTitle)
				}
				.duoVisibilityPriority(.high)
			}
			if let contextWindow = session.contextWindow, contextWindow > 0 {
				ToolbarItem {
					let recent = ContextUsageEstimator.recentWindow(from: session.shown)
					let used = ContextUsageEstimator.estimateTokens(in: recent)
					ContextUsageButton(
						usedTokens: used,
						maxTokens: contextWindow,
						modelLabel: session.modelLabel,
						compactAfterTokens: session.compactAfterTokens
					)
				}
				.duoVisibilityPriority(.low)
			}
			// Only agents with voice on (definition and org) take calls, and only after consent.
			if session.voiceEnabled {
				ToolbarItem {
					CallButton(agent: agent, allowBargeIn: session.voiceInterruptOnSpeech)
						.disabled(!aiConsentAcknowledged)
				}
				.duoVisibilityPriority(.high)
			}
		}
	}
}

/// Tells VoiceOver what changes without the focus moving: finished replies, failures and the connection.
private struct ChatAnnouncements: ViewModifier {
	let session: ChatSession
	let agentName: String

	func body(content: Content) -> some View {
		content
			.onChange(of: session.streaming?.id) { ended, _ in announceReply(ended) }
			.onChange(of: session.errorText) { _, error in announce(error) }
			.onChange(of: session.notice) { _, notice in announce(notice) }
			.onChange(of: session.historyError) { _, error in announce(error) }
			.onChange(of: session.elicitations.map(\.id)) { previous, current in
				let added = Set(current).subtracting(previous)
				if let first = session.elicitations.first(where: { added.contains($0.id) }) {
					announce("\(first.server) is asking a question.")
				}
			}
			.onChange(of: session.status) { previous, status in
				if status == .reconnecting {
					announce("Connection lost. Reconnecting.")
				} else if previous == .reconnecting, status == .connected {
					announce("Connected")
				}
			}
	}

	/// Reads a finished reply, once and not chunk by chunk. A long one is only announced.
	private func announceReply(_ id: String?) {
		guard let id, let text = session.shown.first(where: { $0.id == id })?.text, !text.isEmpty else { return }
		announce(text.count > 500 ? "\(agentName) replied." : "\(agentName): \(text)")
	}

	private func announce(_ text: String?) {
		if let text { AccessibilityNotification.Announcement(text).post() }
	}
}

private struct Composer: View {
	@Bindable var session: ChatSession
	let aiConsentAcknowledged: Bool
	@Environment(AppModel.self) private var model
	@Environment(\.skillAutocompleteAgentID) private var agentID: Agent.ID?
	@ScaledMetric(relativeTo: .title2) private var composerButtonSize: CGFloat = 32
	@FocusState private var isFocused: Bool
	@State private var showsPhotoPicker = false
	@State private var showsFileImporter = false
	@State private var selectedPhotos: [PhotosPickerItem] = []
	@State private var attachmentError: String?
	@State private var isDropTargeted = false
	@State private var sendTrigger = 0
	@State private var stopTrigger = 0
	@State private var skills: [AgentSkill] = []
	@State private var isLoadingSkills = false
	@State private var caretUTF16Offset = 0
	@State private var slashMatch: SkillSlashMatch?
	@State private var slashMatches: [AgentSkill] = []
	@State private var slashIndex = 0
	@State private var dismissedSlashInput: String?

	private var canSend: Bool {
		aiConsentAcknowledged && session.canSendDraft
	}

	private var remainingAttachmentSlots: Int {
		max(0, AttachmentLimits.maxPerMessage - session.pendingAttachments.count)
	}

	private var canAttachMore: Bool {
		aiConsentAcknowledged && !session.isUploadingAttachments && remainingAttachmentSlots > 0
	}

	private var activeSlashIndex: Int {
		slashMatches.isEmpty ? 0 : min(slashIndex, slashMatches.count - 1)
	}

	private var activeSlashSkill: AgentSkill? {
		guard slashMatches.indices.contains(activeSlashIndex) else { return nil }
		return slashMatches[activeSlashIndex]
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			if !slashMatches.isEmpty {
				SkillAutocompleteMenu(
					skills: slashMatches,
					activeIndex: activeSlashIndex,
					onSelect: { applySlashSkill($0.slug) }
				)
				.accessibilityIdentifier("skillSlashMenu")
			}
			if !session.pendingAttachments.isEmpty {
				PendingAttachmentStrip(
					attachments: session.pendingAttachments,
					disabled: session.isUploadingAttachments,
					onRemove: { session.removePendingAttachment(id: $0) }
				)
			}

			HStack(alignment: .bottom, spacing: 8) {
				Menu {
					Button("Photo Library", systemImage: "photo.on.rectangle") {
						showsPhotoPicker = true
					}
					Button("Choose Files", systemImage: "doc") {
						showsFileImporter = true
					}
				} label: {
					Image(systemName: "plus.circle.fill")
						.font(.title2)
						.foregroundStyle(canAttachMore ? Color.secondary : Color.secondary.opacity(0.35))
						.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
				}
				.menuStyle(.borderlessButton)
				.fixedSize()
				.disabled(!canAttachMore)
				.accessibilityLabel("Attach")
				.help("Attach photos or files")

				TextField("Message", text: $session.draft, axis: .vertical)
					.lineLimit(1...8)
					.textFieldStyle(.plain)
					.focused($isFocused)
					.padding(.vertical, 6)
					.padding(.leading, 2)
					.onSubmit(submit)
					.onKeyPress(keys: [.return], phases: .down) { press in
						if press.modifiers.contains(.shift) {
							return .ignored
						}
						if acceptSlashSkillOnReturn() {
							return .handled
						}
						guard canSend else { return .handled }
						send()
						return .handled
					}
					.onKeyPress(keys: [.downArrow], phases: .down) { _ in
						guard !slashMatches.isEmpty else { return .ignored }
						slashIndex = (activeSlashIndex + 1) % slashMatches.count
						return .handled
					}
					.onKeyPress(keys: [.upArrow], phases: .down) { _ in
						guard !slashMatches.isEmpty else { return .ignored }
						slashIndex = (activeSlashIndex - 1 + slashMatches.count) % slashMatches.count
						return .handled
					}
					.onKeyPress(keys: [.tab], phases: .down) { _ in
						guard let chosen = activeSlashSkill else { return .ignored }
						applySlashSkill(chosen.slug)
						return .handled
					}
					.onKeyPress(keys: [.escape], phases: .down) { _ in
						guard !slashMatches.isEmpty else { return .ignored }
						dismissSlashMenu()
						return .handled
					}
					.onChange(of: session.draft) { previous, current in
						dismissedSlashInput = nil
						let hadMatch = slashMatch != nil
						updateCaret(from: previous, to: current)
						refreshMatches(resetIndex: true)
						if slashMatch != nil, !hadMatch {
							Task { await loadSkills() }
						}
					}

				if session.isBusy {
					Button {
						stopTrigger += 1
						Task { await session.stop() }
					} label: {
						Image(systemName: "stop.circle.fill")
							.font(.title2)
							.foregroundStyle(.red)
							.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
					}
					.buttonStyle(.plain)
					.keyboardShortcut(.escape, modifiers: [])
					.disabled(session.status != .connected)
					.accessibilityLabel("Stop")
					.help("Stop generating")

					if canSend {
						Button(action: steer) {
							Image(systemName: "arrow.turn.down.right.circle.fill")
								.font(.title2)
								.foregroundStyle(Color.accentColor)
								.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
						}
						.buttonStyle(.plain)
						.accessibilityLabel("Steer")
						.help("Steer active reply with this message")
					}
				}

				// Sending while a reply runs queues the message.
				Button(action: send) {
					if session.isUploadingAttachments {
						ProgressView()
							.controlSize(.small)
							.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
					} else {
						Image(systemName: "arrow.up.circle.fill")
							.font(.title2)
							.foregroundStyle(canSend ? Color.accentColor : Color.secondary.opacity(0.4))
							.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
					}
				}
				.buttonStyle(.plain)
				.disabled(!canSend)
				.accessibilityLabel(session.isUploadingAttachments ? "Uploading" : "Send")
				.help(session.isBusy ? "Queue message" : "Send message")
			}
		}
		.padding(.horizontal, HareSpacing.md)
		.padding(.vertical, 6)
		.hareGlassSurface(cornerRadius: HareRadius.xl, interactive: true)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.xl, style: .continuous)
				.strokeBorder(
					isDropTargeted
						? HareColors.accent
						: (isFocused ? HareColors.accent.opacity(0.5) : HareColors.separator.opacity(0.5)),
					lineWidth: isDropTargeted ? 2 : 1
				)
		)
		.hareSensoryFeedback(.impact, trigger: sendTrigger)
		.hareSensoryFeedback(.warning, trigger: stopTrigger)
		.padding(.horizontal)
		.padding(.vertical, 10)
		.photosPicker(
			isPresented: $showsPhotoPicker,
			selection: $selectedPhotos,
			maxSelectionCount: max(1, remainingAttachmentSlots),
			matching: .images
		)
		.onChange(of: selectedPhotos) { _, items in
			guard !items.isEmpty else { return }
			selectedPhotos = []
			Task { await importPhotos(items) }
		}
		.fileImporter(
			isPresented: $showsFileImporter,
			allowedContentTypes: AttachmentPlatformHelper.supportedContentTypes(),
			allowsMultipleSelection: true
		) { result in
			switch result {
			case .success(let urls):
				importFiles(urls)
			case .failure(let error):
				attachmentError = error.localizedDescription
			}
		}
		.dropDestination(for: URL.self) { urls, _ in
			guard canAttachMore, !urls.isEmpty else { return false }
			importFiles(urls)
			return true
		} isTargeted: { targeted in
			isDropTargeted = targeted
		}
		.alert("Could Not Attach File", isPresented: Binding(
			get: { attachmentError != nil },
			set: { if !$0 { attachmentError = nil } }
		)) {
			Button("OK", role: .cancel) { attachmentError = nil }
		} message: {
			Text(attachmentError ?? "")
		}
		.task(id: agentID) {
			caretUTF16Offset = session.draft.utf16.count
			await loadSkills()
		}
		.onChange(of: session.isBusy) { wasBusy, isBusy in
			if wasBusy, !isBusy {
				Task { await loadSkills() }
			}
		}
	}

	private func submit() {
		if acceptSlashSkillOnReturn() { return }
		send()
	}

	private func send() {
		guard canSend else { return }
		sendTrigger += 1
		Task { await session.send() }
	}

	private func steer() {
		guard canSend else { return }
		sendTrigger += 1
		Task { await session.steer() }
	}

	private func acceptSlashSkillOnReturn() -> Bool {
		guard let chosen = activeSlashSkill else { return false }
		if session.draft.lowercased() == "/\(chosen.slug)" { return false }
		applySlashSkill(chosen.slug)
		return true
	}

	private func applySlashSkill(_ slug: String) {
		guard let match = slashMatch else { return }
		let replacement = "/\(slug) "
		let updated = replacingUTF16Range(in: session.draft, range: match.range, with: replacement)
		let caret = min(match.range.lowerBound + replacement.utf16.count, updated.utf16.count)
		session.draft = updated
		caretUTF16Offset = caret
		dismissedSlashInput = nil
		slashIndex = 0
		slashMatch = nil
		slashMatches = []
		isFocused = true
	}

	private func dismissSlashMenu() {
		dismissedSlashInput = session.draft
		slashMatch = nil
		slashMatches = []
	}

	private func refreshMatches(resetIndex: Bool = false) {
		guard dismissedSlashInput != session.draft else {
			slashMatch = nil
			slashMatches = []
			return
		}
		guard let match = SkillSlashAutocomplete.match(in: session.draft, caretUTF16Offset: caretUTF16Offset) else {
			slashMatch = nil
			slashMatches = []
			slashIndex = 0
			return
		}
		let query = match.query
		let matches = skills.filter { skill in
			query.isEmpty
				|| skill.slug.lowercased().contains(query)
				|| skill.title.lowercased().contains(query)
				|| skill.description.lowercased().contains(query)
		}
		slashMatch = match
		slashMatches = matches
		if resetIndex || slashIndex >= matches.count {
			slashIndex = 0
		}
	}

	private func updateCaret(from previous: String, to current: String) {
		guard !current.isEmpty else {
			caretUTF16Offset = 0
			return
		}
		let oldUnits = Array(previous.utf16)
		let newUnits = Array(current.utf16)
		var prefix = 0
		while prefix < oldUnits.count, prefix < newUnits.count, oldUnits[prefix] == newUnits[prefix] {
			prefix += 1
		}
		var suffix = 0
		while suffix < oldUnits.count - prefix, suffix < newUnits.count - prefix,
			oldUnits[oldUnits.count - 1 - suffix] == newUnits[newUnits.count - 1 - suffix]
		{
			suffix += 1
		}
		caretUTF16Offset = prefix + (newUnits.count - prefix - suffix)
	}

	private func replacingUTF16Range(in text: String, range: Range<Int>, with replacement: String) -> String {
		let length = text.utf16.count
		let lowerOffset = min(max(range.lowerBound, 0), length)
		let upperOffset = min(max(range.upperBound, lowerOffset), length)
		let lower = String.Index(utf16Offset: lowerOffset, in: text)
		let upper = String.Index(utf16Offset: upperOffset, in: text)
		return text.replacingCharacters(in: lower..<upper, with: replacement)
	}

	@MainActor
	private func loadSkills() async {
		guard !isLoadingSkills, let orgID = model.selectedOrgID, let agentID else { return }
		isLoadingSkills = true
		defer { isLoadingSkills = false }
		do {
			let loaded = try await model.client.listAgentSkills(orgId: orgID, agentId: agentID)
			skills = loaded.filter { $0.status == .active }
		} catch {
			// Skill suggestions are optional; keep the previous list when the fetch fails.
		}
		refreshMatches()
	}

	private func importPhotos(_ items: [PhotosPickerItem]) async {
		for item in items {
			do {
				guard let data = try await item.loadTransferable(type: Data.self) else { continue }
				let contentType = item.supportedContentTypes.first
				let ext = contentType?.preferredFilenameExtension ?? "jpg"
				let suggestedName = "photo.\(ext)"
				guard let normalized = AttachmentPlatformHelper.normalizePickedImage(
					data: data, suggestedFilename: suggestedName, contentType: contentType)
				else {
					throw AttachmentError.unsupportedType(suggestedName)
				}
				try session.addPendingAttachment(
					filename: normalized.filename, mediaType: normalized.mediaType, data: normalized.data)
			} catch {
				attachmentError = error.localizedDescription
				break
			}
		}
	}

	private func importFiles(_ urls: [URL]) {
		for url in urls {
			let accessed = url.startAccessingSecurityScopedResource()
			defer { if accessed { url.stopAccessingSecurityScopedResource() } }
			do {
				let values = try url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .nameKey])
				let filename = values.name ?? url.lastPathComponent
				if let size = values.fileSize, size > AttachmentLimits.maxBytes {
					throw AttachmentError.tooLarge(filename: filename, maxBytes: AttachmentLimits.maxBytes)
				}
				let data = try Data(contentsOf: url)
				if let contentType = values.contentType, contentType.conforms(to: .image),
					let normalized = AttachmentPlatformHelper.normalizePickedImage(
						data: data, suggestedFilename: filename, contentType: contentType)
				{
					try session.addPendingAttachment(
						filename: normalized.filename, mediaType: normalized.mediaType, data: normalized.data)
				} else {
					let declared = values.contentType?.preferredMIMEType
					try session.addPendingAttachment(filename: filename, mediaType: declared, data: data)
				}
			} catch {
				attachmentError = error.localizedDescription
				break
			}
		}
	}
}

private struct IdentifiedPart: Identifiable {
	let id: String
	let part: UIPart
}

extension UIMessage {
	fileprivate var identifiedParts: [IdentifiedPart] {
		var toolCounts: [String: Int] = [:]
		return uiParts.enumerated().map { index, part in
			let partID: String
			switch part {
			case .tool(let tool):
				let seen = toolCounts[tool.toolCallId, default: 0]
				toolCounts[tool.toolCallId] = seen + 1
				partID = seen == 0 ? "\(id)-tool-\(tool.toolCallId)" : "\(id)-tool-\(tool.toolCallId)-\(seen)"
			default:
				partID = "\(id)-part-\(index)-\(part.kindKey)"
			}
			return IdentifiedPart(id: partID, part: part)
		}
	}

	/// Message content in display order: runs of reasoning and already-answered tool parts collapse into one compact
	/// activity group; anything waiting for approval stays a standalone, expanded tool card.
	fileprivate var displayItems: [MessageDisplayItem] {
		var items: [MessageDisplayItem] = []
		var activity: [IdentifiedPart] = []

		func flushActivity() {
			guard !activity.isEmpty else { return }
			items.append(.activity(ActivityGroup(items: activity)))
			activity.removeAll()
		}

		for item in identifiedParts {
			// Step boundaries render nothing, so they do not break an activity run.
			if case .stepStart = item.part { continue }
			if Self.isCollapsibleActivity(item.part) {
				activity.append(item)
			} else {
				flushActivity()
				items.append(.part(item))
			}
		}
		flushActivity()
		return items
	}

	private static func isCollapsibleActivity(_ part: UIPart) -> Bool {
		switch part {
		case .reasoning:
			true
		case .tool(let tool):
			!tool.needsApproval && !tool.isPausedCodeRun
		default:
			false
		}
	}
}

extension UIPart {
	fileprivate var kindKey: String {
		switch self {
		case .text: "text"
		case .reasoning: "reasoning"
		case .tool: "tool"
		case .stepStart: "stepStart"
		case .data(let name, _): "data-\(name)"
		case .file: "file"
		case .source: "source"
		case .unknown(let type, _): "unknown-\(type)"
		}
	}
}

private enum MessageDisplayItem: Identifiable {
	case part(IdentifiedPart)
	case activity(ActivityGroup)

	var id: String {
		switch self {
		case .part(let item): item.id
		case .activity(let group): group.id
		}
	}
}

/// A run of consecutive reasoning and non-approval tool parts rendered as one collapsed pill.
private struct ActivityGroup: Identifiable {
	let id: String
	let items: [IdentifiedPart]
	let reasoningCount: Int
	let toolCount: Int
	let hasStreamingReasoning: Bool

	init(items: [IdentifiedPart]) {
		self.items = items
		// Keyed on the first part so the pill keeps its identity while more activity streams in.
		self.id = "activity-\(items.first?.id ?? "empty")"
		self.reasoningCount = items.reduce(0) { count, item in
			if case .reasoning = item.part { return count + 1 }
			return count
		}
		self.toolCount = items.reduce(0) { count, item in
			if case .tool = item.part { return count + 1 }
			return count
		}
		self.hasStreamingReasoning = items.contains { item in
			if case .reasoning(_, let streaming) = item.part { return streaming }
			return false
		}
	}

	var hasTools: Bool { toolCount > 0 }

	var symbolName: String {
		if hasStreamingReasoning {
			"hourglass"
		} else if hasTools {
			"wrench.and.screwdriver"
		} else {
			"sparkles"
		}
	}

	var title: String {
		let reasoningTitle = reasoningCount > 0 ? (hasStreamingReasoning ? "Thinking" : "Reasoning") : nil
		let toolTitle: String? = toolCount > 0 ? "\(toolCount) \(toolCount == 1 ? "tool" : "tools")" : nil
		return switch (reasoningTitle, toolTitle) {
		case (let reasoning?, let tools?):
			"\(reasoning) · \(tools)"
		case (let reasoning?, nil):
			reasoning
		case (nil, let tools?):
			tools
		case (nil, nil):
			"Activity"
		}
	}

	/// Alternating columns for the two-column activity card reflow.
	func cardColumn(for item: IdentifiedPart) -> Int? {
		guard let index = items.firstIndex(where: { $0.id == item.id }) else { return nil }
		return index % 2
	}
}

private enum ReportState: Equatable {
	case idle
	case reporting
	case reported
	case failed(String)
}

/// Asks for a new answer to the last question.
private struct RetryAction {
	let isEnabled: Bool
	let run: () -> Void
}

private struct ChatThinkingRow: View {
	let isWorking: Bool
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	var body: some View {
		HStack {
			HStack(spacing: 8) {
				Image(systemName: "ellipsis")
					.symbolEffect(.variableColor.iterative, isActive: !reduceMotion)
					.foregroundStyle(.secondary)
				Text(isWorking ? "Working…" : "Thinking…")
					.font(.callout)
					.foregroundStyle(.secondary)
			}
			.padding(.horizontal, 12)
			.padding(.vertical, 8)
			.background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
			.accessibilityElement(children: .combine)
			.accessibilityLabel(isWorking ? "Working" : "Thinking")
			Spacer(minLength: 40)
		}
	}
}

private struct MessageRow: View {
	let message: UIMessage
	let time: Date?
	let queued: Bool
	let streaming: Bool
	/// Why the turn that stopped at this message failed.
	let failure: String?
	/// Set on the newest message only.
	let retry: RetryAction?
	let speechReader: SpeechReader
	let onCancel: () -> Void
	var onSteer: (() -> Void)? = nil
	let onReport: () async throws -> Void
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var reportState: ReportState = .idle
	@State private var showsTimestamp = false

	private var isUser: Bool { message.role == .user }

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			bubble
			if let failure {
				VStack(alignment: .leading, spacing: 8) {
					Label(failure, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
					if let retry {
						Button("Retry", systemImage: "arrow.clockwise", action: retry.run)
							.buttonStyle(.borderless)
							.disabled(!retry.isEnabled)
					}
				}
				.font(.callout)
				.frame(maxWidth: .infinity, alignment: .leading)
			}
		}
	}

	private var bubble: some View {
		Group {
			if isUser {
				HStack {
					Spacer(minLength: 48)
					messageContent
						.padding(12)
						.background(
							Color.accentColor.opacity(0.14),
							in: RoundedRectangle(cornerRadius: 16, style: .continuous)
						)
						.overlay(
							RoundedRectangle(cornerRadius: 16, style: .continuous)
								.strokeBorder(Color.accentColor.opacity(0.22))
						)
				}
			} else {
				messageContent
					.frame(maxWidth: .infinity, alignment: .leading)
					.padding(.vertical, 4)
					.contentShape(Rectangle())
			}
		}
		.contextMenu {
			Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(message.text) }
				.disabled(message.text.isEmpty)
			if !isUser, !message.text.isEmpty {
				let isSpeaking = speechReader.speakingMessageID == message.id
				Button(isSpeaking ? "Stop Reading" : "Read Aloud", systemImage: isSpeaking ? "stop.fill" : "speaker.wave.2") {
					speechReader.toggle(messageID: message.id, text: message.text)
				}
			}
			if let retry, retry.isEnabled {
				Button("Retry", systemImage: "arrow.clockwise", action: retry.run)
			}
			if time != nil {
				Button(showsTimestamp ? "Hide Timestamp" : "Show Timestamp", systemImage: "clock") {
					showsTimestamp.toggle()
				}
			}
			Button {
				report()
			} label: {
				Label(reportTitle, systemImage: reportIcon)
			}
			.disabled(reportState == .reporting || reportState == .reported)
			.accessibilityLabel(reportAccessibilityLabel)
		}
	}

	private var messageContent: some View {
		VStack(alignment: .leading, spacing: 6) {
			if streaming || (showsTimestamp && time != nil) {
				HStack(spacing: 6) {
					if streaming {
						HStack(spacing: 4) {
							Image(systemName: "ellipsis")
								.symbolEffect(.variableColor.iterative, isActive: !reduceMotion)
								.foregroundStyle(.secondary)
							Text("Replying")
								.font(.caption2)
								.foregroundStyle(.secondary)
						}
						.accessibilityLabel("Replying")
					}
					if showsTimestamp, let time {
						Text(time, format: .dateTime.hour().minute())
							.font(.caption2)
							.foregroundStyle(.secondary)
					}
				}
			}

			if message.id.hasPrefix(ChatSession.summaryPrefix) {
				DisclosureGroup("Earlier conversation, summarized") {
					Text(message.text)
				}
			} else {
				ForEach(message.displayItems) { item in
					switch item {
					case .part(let partItem):
						PartView(part: partItem.part)
					case .activity(let group):
						ActivityGroupRow(group: group)
					}
				}
			}

			if queued {
				HStack(spacing: 8) {
					Label("Queued", systemImage: "clock")
						.font(.caption)
						.foregroundStyle(.secondary)
					if let onSteer {
						Button("Steer Now", action: onSteer)
							.buttonStyle(.borderless)
							.font(.caption)
							.accessibilityLabel("Steer Now")
					}
					Button("Cancel", role: .cancel, action: onCancel)
						.buttonStyle(.borderless)
						.font(.caption)
						.accessibilityLabel("Cancel Queued Message")
				}
			}

			switch reportState {
			case .reporting:
				Label("Reporting message…", systemImage: "hourglass")
					.font(.caption)
					.foregroundStyle(.secondary)
					.accessibilityLabel("Reporting message")
			case .reported:
				Label("Message reported. Thank you.", systemImage: "checkmark.circle")
					.font(.caption)
					.foregroundStyle(.secondary)
					.accessibilityLabel("Message reported")
			case .failed(let error):
				Label("Could not report message: \(error)", systemImage: "exclamationmark.triangle")
					.font(.caption)
					.foregroundStyle(.red)
					.accessibilityLabel("Could not report message: \(error)")
			case .idle:
				EmptyView()
			}
		}
	}

	private var reportTitle: String {
		switch reportState {
		case .reporting: "Reporting…"
		case .reported: "Message Reported"
		case .failed, .idle: "Report Message"
		}
	}

	private var reportIcon: String {
		switch reportState {
		case .reporting: "hourglass"
		case .reported: "checkmark.circle"
		case .failed, .idle: "flag"
		}
	}

	private var reportAccessibilityLabel: String {
		switch reportState {
		case .reporting: "Reporting message"
		case .reported: "Message reported"
		case .failed, .idle: "Report Message"
		}
	}

	private func report() {
		guard reportState != .reporting, reportState != .reported else { return }
		reportState = .reporting
		Task {
			do {
				try await onReport()
				reportState = .reported
				AccessibilityNotification.Announcement("Message reported. Thank you.").post()
			} catch {
				reportState = .failed(error.localizedDescription)
				AccessibilityNotification.Announcement("Could not report message. \(error.localizedDescription)").post()
			}
		}
	}
}

/// Compact, collapsed-by-default pill for a run of thinking and tool activity.
private struct ActivityGroupRow: View {
	let group: ActivityGroup
	@State private var isExpanded = false
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	@Environment(\.layoutDirection) private var layoutDirection
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	var body: some View {
		DisclosureGroup(isExpanded: $isExpanded) {
			activityItems
				.padding(.top, 4)
		} label: {
			Label(group.title, systemImage: group.symbolName)
				.font(.caption.weight(.medium))
				.foregroundStyle(.secondary)
				.accessibilityLabel(group.title)
		}
		.padding(.horizontal, 10)
		.padding(.vertical, 8)
		.background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 12, style: .continuous)
				.strokeBorder(.separator.opacity(0.3))
		)
	}

	/// Cards reflow into two columns on regular-width displays. Accessibility Dynamic Type stays in
	/// one column, and `AnyLayout` keeps each card's identity and state across a width change.
	private var activityItems: some View {
		let layout: AnyLayout = usesSingleColumn
			? AnyLayout(VStackLayout(alignment: .leading, spacing: ChatLayoutMetrics.cardSpacing))
			: AnyLayout(ActivityCardLayout(
				spacing: ChatLayoutMetrics.cardSpacing,
				minimumColumnWidth: ChatLayoutMetrics.minimumCardColumnWidth,
				layoutDirection: layoutDirection
			))
		return layout {
			ForEach(group.items) { item in
				PartView(part: item.part)
					.frame(maxHeight: .infinity, alignment: .topLeading)
					.cardColumn(group.cardColumn(for: item))
			}
		}
	}

	private var usesSingleColumn: Bool {
		if dynamicTypeSize.isAccessibilitySize { return true }
		#if os(iOS)
			return sizeClass == .compact
		#else
			return false
		#endif
	}
}

/// The column an activity card belongs to in the two-column reflow; nil spans the full width.
private struct CardColumnKey: LayoutValueKey {
	nonisolated static let defaultValue: Int? = nil
}

private extension View {
	func cardColumn(_ column: Int?) -> some View {
		layoutValue(key: CardColumnKey.self, value: column)
	}
}

/// Row-major two-column layout for activity cards. Each row takes its tallest card's height, children
/// without a column span the full width, and narrow proposals fall back to a single column.
private struct ActivityCardLayout: Layout {
	private struct Placement {
		let index: Int
		let frame: CGRect
	}

	private struct Plan {
		let placements: [Placement]
		let width: CGFloat
		let height: CGFloat
	}

	let spacing: CGFloat
	let minimumColumnWidth: CGFloat
	let layoutDirection: LayoutDirection

	nonisolated func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		let plan = makePlan(width: proposal.width, subviews: subviews)
		return CGSize(width: proposal.width ?? plan.width, height: plan.height)
	}

	nonisolated func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let plan = makePlan(width: bounds.width, subviews: subviews)
		for placement in plan.placements {
			let x = layoutDirection == .rightToLeft
				? bounds.maxX - placement.frame.maxX
				: bounds.minX + placement.frame.minX
			subviews[placement.index].place(
				at: CGPoint(x: x, y: bounds.minY + placement.frame.minY),
				proposal: ProposedViewSize(width: placement.frame.width, height: placement.frame.height)
			)
		}
	}

	nonisolated private func makePlan(width proposedWidth: CGFloat?, subviews: Subviews) -> Plan {
		let columnCount = max(1, subviews.reduce(1) { count, subview in
			let column = subview[CardColumnKey.self]
			return max(count, (column ?? 0) + 1)
		})
		let width = proposedWidth.flatMap { $0.isFinite ? $0 : nil }
		let fitsColumns = columnCount > 1
			&& (width ?? 0) >= minimumColumnWidth * CGFloat(columnCount) + spacing * CGFloat(columnCount - 1)

		guard fitsColumns, let finiteWidth = width else {
			return singleColumnPlan(width: width, subviews: subviews)
		}

		let columnWidth = (finiteWidth - spacing * CGFloat(columnCount - 1)) / CGFloat(columnCount)
		var placements: [Placement] = []
		var row: [(index: Int, column: Int)] = []
		var y: CGFloat = 0

		func flushRow() {
			guard !row.isEmpty else { return }
			let heights = row.map {
				subviews[$0.index].sizeThatFits(ProposedViewSize(width: columnWidth, height: nil)).height
			}
			let rowHeight = heights.max() ?? 0
			for entry in row {
				placements.append(Placement(
					index: entry.index,
					frame: CGRect(
						x: CGFloat(entry.column) * (columnWidth + spacing),
						y: y,
						width: columnWidth,
						height: rowHeight
					)
				))
			}
			row.removeAll(keepingCapacity: true)
			y += rowHeight + spacing
		}

		for index in subviews.indices {
			if let column = subviews[index][CardColumnKey.self], (0..<columnCount).contains(column) {
				if row.contains(where: { $0.column == column }) { flushRow() }
				row.append((index: index, column: column))
			} else {
				flushRow()
				let size = subviews[index].sizeThatFits(ProposedViewSize(width: finiteWidth, height: nil))
				placements.append(Placement(index: index, frame: CGRect(x: 0, y: y, width: finiteWidth, height: size.height)))
				y += size.height + spacing
			}
		}
		flushRow()
		return Plan(placements: placements, width: finiteWidth, height: max(0, y - spacing))
	}

	nonisolated private func singleColumnPlan(width: CGFloat?, subviews: Subviews) -> Plan {
		var placements: [Placement] = []
		var y: CGFloat = 0
		var widest: CGFloat = 0
		for index in subviews.indices {
			let size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil))
			let rowWidth = width ?? size.width
			widest = max(widest, rowWidth)
			placements.append(Placement(index: index, frame: CGRect(x: 0, y: y, width: rowWidth, height: size.height)))
			y += size.height + spacing
		}
		return Plan(placements: placements, width: widest, height: max(0, y - spacing))
	}
}

/// A tool call: its input and output, and Approve / Deny while it waits for the member.
private struct ToolRow: View {
	let tool: UIPart.ToolPart
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var answered = false
	@State private var expanded = false

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			DisclosureGroup(isExpanded: $expanded) {
				VStack(alignment: .leading, spacing: 6) {
					if let input = tool.input { JSONBlock(title: "Input", value: input) }
					if let output = tool.output { JSONBlock(title: "Output", value: output) }
					if let error = tool.errorText {
						Text(error)
							.font(.callout)
							.foregroundStyle(.red)
					}
				}
				.padding(.top, 4)
			} label: {
				HStack(spacing: 8) {
					Label(UIPart.toolTitle(tool.name), systemImage: icon)
						.font(.subheadline.weight(.medium))
						.accessibilityValue(stateText)
					Spacer(minLength: 8)
					StatusBadge(text: stateText, tint: stateTint)
				}
			}

			ForEach(session?.subAgents.runs(forToolCall: tool.toolCallId) ?? []) { run in
				SubAgentRow(run: run)
			}

			ForEach(session?.asyncTools.runs(forToolCall: tool.toolCallId) ?? []) { run in
				BackgroundRunRow(run: run)
			}

			if tool.needsApproval {
				Text("\(UIPart.toolTitle(tool.name)) needs your approval to run.")
					.font(.callout)
				HStack {
					Button("Deny", systemImage: "xmark", role: .destructive) { answer(false) }
						.buttonStyle(.bordered)
					Button("Approve", systemImage: "checkmark") { answer(true) }
						.buttonStyle(.borderedProminent)
				}
				.disabled(answered || session?.status != .connected)
			} else if let codeRun = tool.codeRun, codeRun.status == .paused {
				PausedCodeRunView(executionId: codeRun.executionId)
			} else if let approved = tool.approved {
				Label(approved ? "Approved" : "Denied", systemImage: approved ? "checkmark.circle" : "xmark.circle")
					.font(.caption)
					.foregroundStyle(approved ? .green : .secondary)
			}
		}
		.padding(10)
		.frame(maxHeight: .infinity, alignment: .topLeading)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 12, style: .continuous)
				.strokeBorder(.separator.opacity(0.4))
		)
		.onChange(of: tool.toolCallId) { _, _ in
			answered = false
		}
		.onChange(of: tool.needsApproval || tool.isPausedCodeRun, initial: true) { before, needsAttention in
			guard needsAttention else { return }
			answered = false
			// Show what is being approved.
			expanded = true
			if !before {
				AccessibilityNotification.Announcement("\(UIPart.toolTitle(tool.name)) needs your approval to run.").post()
			}
		}
	}

	private var icon: String {
		switch tool.effectiveState {
		case "approval-requested": "hand.raised"
		case "output-available": "wrench.and.screwdriver"
		case "output-error": "exclamationmark.triangle"
		case "output-denied": "xmark.circle"
		default: "hourglass"
		}
	}

	private var stateText: String {
		switch tool.effectiveState {
		case "approval-requested": "Needs approval"
		case "output-available": "Done"
		case "output-error": "Failed"
		case "output-denied": "Denied"
		default: "Running"
		}
	}

	private var stateTint: Color {
		switch tool.effectiveState {
		case "approval-requested": .orange
		case "output-available": .green
		case "output-error", "output-denied": .red
		default: .secondary
		}
	}

	private func answer(_ approved: Bool) {
		answered = true
		Task {
			// Offer the buttons again when the answer didn't go out.
			if await session?.answerApproval(tool, approved: approved) != true { answered = false }
		}
	}
}

/// Inline approval controls for a sandboxed code run paused on a tool call (`tools.codeExecution`).
/// Loads the exact pending arguments from the agent (`pendingExecutions`) so the member approves what will actually run.
private struct PausedCodeRunView: View {
	let executionId: String
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var action: PendingCodeAction?
	@State private var isLoading = true
	@State private var isDeciding = false
	@State private var loadError: String?
	@State private var decisionError: String?
	@State private var reloadToken = 0

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			if let action {
				Text("Allow this code to run \(UIPart.toolTitle(action.method))?")
					.font(.callout.weight(.medium))
				JSONBlock(title: "Arguments", value: action.args ?? .object([:]))
				if let decisionError {
					Label(decisionError, systemImage: "exclamationmark.triangle")
						.font(.caption)
						.foregroundStyle(.red)
				}
				HStack(spacing: 8) {
					Button("Deny", systemImage: "xmark", role: .destructive) {
						decide(approved: false, seq: nil)
					}
					.buttonStyle(.bordered)
					Button("Approve", systemImage: "checkmark") {
						decide(approved: true, seq: action.seq)
					}
					.buttonStyle(.borderedProminent)
					if isDeciding {
						ProgressView().controlSize(.small)
					}
				}
				.disabled(isDeciding || session?.status != .connected)
			} else if isLoading {
				HStack(spacing: 6) {
					ProgressView().controlSize(.small)
					Text("Loading what this code wants to do…")
						.font(.callout)
						.foregroundStyle(.secondary)
				}
			} else if let loadError {
				Text("Could not load what this code wants to do")
					.font(.callout.weight(.medium))
				Text(loadError)
					.font(.caption)
					.foregroundStyle(.secondary)
				Button("Try Again", systemImage: "arrow.clockwise") {
					reloadToken += 1
				}
				.buttonStyle(.bordered)
				.disabled(isDeciding)
			} else {
				Text("This run is no longer waiting for approval.")
					.font(.callout)
					.foregroundStyle(.secondary)
			}
		}
		.padding(.top, 4)
		.accessibilityIdentifier("pausedCodeRun.\(executionId)")
		.task(id: "\(executionId)-\(reloadToken)-\(session?.status == .connected)") {
			await loadPending()
		}
	}

	private func loadPending() async {
		guard let session else {
			isLoading = false
			return
		}
		isLoading = true
		loadError = nil
		do {
			let pending = try await session.pendingExecutions(executionId: executionId)
			let previous = action?.id
			action = pending.first
			if let next = pending.first, next.id != previous {
				AccessibilityNotification.Announcement(
					"Allow this code to run \(UIPart.toolTitle(next.method))?"
				).post()
			}
		} catch {
			loadError = error.localizedDescription
		}
		isLoading = false
	}

	private func decide(approved: Bool, seq: Int?) {
		guard let session, !isDeciding else { return }
		isDeciding = true
		decisionError = nil
		Task {
			defer { isDeciding = false }
			do {
				if approved {
					try await session.approveExecution(executionId: executionId, seq: seq)
				} else {
					try await session.rejectExecution(executionId: executionId)
				}
			} catch {
				decisionError = error.localizedDescription
				AccessibilityNotification.Announcement(error.localizedDescription).post()
			}
			// A resumed run can pause again under the same executionId on its next action.
			await loadPending()
		}
	}
}

/// A background (async) tool run attached to a tool call: spinner, elapsed timer, Cancel action,
/// and expandable late result or error (`#706`, `#695`).
private struct BackgroundRunRow: View {
	let run: AsyncToolRun
	@Environment(ChatSession.self) private var session: ChatSession?
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var expanded = false
	@State private var cancelling = false
	@State private var cancelError: String?

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				if run.status == .running {
					ProgressView().controlSize(.small)
				} else {
					Image(systemName: icon)
						.foregroundStyle(badgeTone.foregroundColor)
						.accessibilityHidden(true)
				}
				Text(UIPart.toolTitle(run.toolName))
					.font(HareTypography.subheadline.weight(.medium))
					.lineLimit(1)
				HareBadge(statusLabel, tone: badgeTone)
				elapsedLabel
				Spacer(minLength: HareSpacing.xs)
				if run.status == .running {
					Button("Cancel", systemImage: "xmark") {
						cancelRun()
					}
					.font(HareTypography.caption)
					.buttonStyle(.bordered)
					.controlSize(.mini)
					.disabled(cancelling || session?.status != .connected)
				} else if run.summary != nil || run.error != nil {
					Button(expanded ? "Hide" : "Details") {
						withAnimation(HareMotion.animation(HareMotion.snappy, reduceMotion: reduceMotion)) {
							expanded.toggle()
						}
					}
					.font(HareTypography.caption)
					.buttonStyle(.borderless)
				}
			}

			if let cancelError {
				HareInlineErrorView(cancelError)
			}

			if expanded || run.error != nil || run.status == .timedOut {
				if let error = run.error {
					HareInlineErrorView(error)
				} else if run.status == .timedOut {
					HareInlineErrorView("Timed out after reaching its budget.")
				}
				if expanded, let summary = run.summary, !summary.isEmpty {
					Text(summary)
						.font(HareTypography.callout)
						.foregroundStyle(.secondary)
						.textSelection(.enabled)
				}
			}
		}
		.padding(HareSpacing.sm)
		.background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: HareRadius.sm, style: .continuous))
	}

	@ViewBuilder
	private var elapsedLabel: some View {
		if run.status == .running {
			TimelineView(.periodic(from: .now, by: 1)) { context in
				Text(AsyncToolRun.elapsedText(from: run.startedAt, to: context.date.timeIntervalSince1970 * 1000))
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
					.monospacedDigit()
			}
		} else if let endedAt = run.endedAt {
			Text(AsyncToolRun.elapsedText(from: run.startedAt, to: endedAt))
				.font(HareTypography.caption)
				.foregroundStyle(.secondary)
				.monospacedDigit()
		}
	}

	private var statusLabel: String {
		switch run.status {
		case .running: "Running"
		case .completed: "Done"
		case .timedOut: "Timed out"
		case .failed: "Failed"
		case .cancelled: "Cancelled"
		}
	}

	private var badgeTone: HareBadgeTone {
		switch run.status {
		case .running: .info
		case .completed: .success
		case .timedOut, .cancelled: .warning
		case .failed: .error
		}
	}

	private var icon: String {
		switch run.status {
		case .running: "clock"
		case .completed: "checkmark.circle.fill"
		case .timedOut: "clock.badge.exclamationmark"
		case .failed: "exclamationmark.triangle.fill"
		case .cancelled: "xmark.circle"
		}
	}

	private func cancelRun() {
		guard let session, !cancelling else { return }
		cancelling = true
		cancelError = nil
		Task {
			defer { cancelling = false }
			do {
				try await session.cancelAsyncTool(handleId: run.handleId)
			} catch {
				cancelError = error.localizedDescription
			}
		}
	}
}

/// A sub-agent working for a tool call: its status, progress and live text, then its answer or error.
private struct SubAgentRow: View {
	let run: SubAgentRun

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			HStack(spacing: 8) {
				Label {
					Text(run.name)
						.font(.subheadline.weight(.medium))
				} icon: {
					if run.status == .running {
						ProgressView().controlSize(.small)
					} else {
						Image(systemName: icon)
					}
				}
				Spacer(minLength: 8)
				StatusBadge(text: statusText, tint: statusTint)
			}
			if run.status == .running {
				if let progress = run.progress {
					if let fraction = progress.fraction {
						ProgressView(progress.text, value: fraction)
					} else {
						Text(progress.text).font(.caption).foregroundStyle(.secondary)
					}
				}
				if !run.text.isEmpty {
					Text(run.text).font(.callout).foregroundStyle(.secondary).lineLimit(4)
				}
			}
			if let error = run.error {
				Text(error).font(.callout).foregroundStyle(.red)
			}
			if run.status == .completed, let summary = run.summary {
				Text(summary).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
			}
		}
		.padding(8)
		.background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
	}

	private var statusText: String {
		let status = switch run.status {
		case .running: "Working"
		case .completed: "Done"
		case .error: "Failed"
		case .aborted: "Stopped"
		case .interrupted: "Interrupted"
		}
		return run.reason.map { "\(status) (\($0))" } ?? status
	}

	private var statusTint: Color {
		switch run.status {
		case .running: .blue
		case .completed: .green
		case .error, .interrupted: .red
		case .aborted: .orange
		}
	}

	private var icon: String {
		switch run.status {
		case .running: "hourglass"
		case .completed: "checkmark.circle"
		case .error, .interrupted: "exclamationmark.triangle"
		case .aborted: "stop.circle"
		}
	}
}

private struct StatusBadge: View {
	let text: String
	let tint: Color

	var body: some View {
		Text(text)
			.font(.caption2.weight(.medium))
			.foregroundStyle(tint)
			.padding(.horizontal, 7)
			.padding(.vertical, 2)
			.background(tint.opacity(0.14), in: Capsule())
	}
}

private struct PartView: View {
	let part: UIPart

	var body: some View {
		switch part {
		case .text(let text, _):
			MarkdownBlockView(text: text)
		case .reasoning(let text, let streaming):
			DisclosureGroup(streaming ? "Thinking…" : "Reasoning") {
				Text(text)
					.foregroundStyle(.secondary)
					.textSelection(.enabled)
			}
		case .tool(let tool):
			ToolRow(tool: tool)
		case .stepStart:
			EmptyView()
		case .data("agent-progress", let data):
			let progress = AgentProgress(data)
			if let fraction = progress.fraction {
				ProgressView(progress.text, value: fraction)
			} else {
				Label(progress.text, systemImage: "hourglass").foregroundStyle(.secondary)
			}
		case .data(let name, let data):
			Label(data["text"]?.string ?? data["message"]?.string ?? name, systemImage: "info.circle")
				.foregroundStyle(.secondary)
		case .file(let url, let mediaType, let filename):
			if mediaType.hasPrefix("audio/"), let audioURL = URL(string: url), !url.hasPrefix("data:") {
				AudioFilePlayerView(url: audioURL, title: filename)
			} else {
				AttachmentPillView(url: url, mediaType: mediaType, filename: filename)
			}
		case .source(let url, let title):
			InlineCitationChip(url: url, title: title)
		case .unknown(let type, let raw):
			DisclosureGroup("Unsupported content (\(type.isEmpty ? "untyped" : type))") {
				JSONBlock(title: nil, value: raw)
			}
		}
	}
}

private struct JSONBlock: View {
	let title: String?
	let value: JSONValue

	var body: some View {
		VStack(alignment: .leading) {
			if let title {
				Text(title).font(.caption).foregroundStyle(.secondary)
			}
			Text(value.string ?? value.prettyString)
				.font(.caption.monospaced())
				.textSelection(.enabled)
		}
	}
}

enum Pasteboard {
	static func copy(_ text: String) {
		#if os(macOS)
			NSPasteboard.general.clearContents()
			NSPasteboard.general.setString(text, forType: .string)
		#else
			UIPasteboard.general.string = text
		#endif
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true))
	return NavigationStack {
		ChatView(agent: StubHareClient.sampleAgents["org_personal"]![0])
	}
	.environment(model)
	.task { await model.restore() }
}
