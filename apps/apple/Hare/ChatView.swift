import Accessibility
import HareKit
import HareUI
import PhotosUI
import SwiftUI
#if os(iOS)
import UIKit
#endif
import UniformTypeIdentifiers

/// Layout measures for chat. The transcript keeps a readable line length on wide displays, and
/// activity cards reflow into two columns when the display offers room for both.
enum ChatLayoutMetrics {
	static let readableWidth: CGFloat = 700
	static let cardSpacing: CGFloat = HareSpacing.xs
	static let minimumCardColumnWidth: CGFloat = 260
}

/// The thread with an agent: messages rendered from `UIMessage` parts, streaming, send while busy with
/// queued messages, stop, retry, copy, timestamps and the history pager. Stock SwiftUI only.
#if os(iOS)

@MainActor func tallestScrollView() -> UIScrollView? {
	var found: [UIScrollView] = []
	func walk(_ view: UIView) { if let s = view as? UIScrollView { found.append(s) }; view.subviews.forEach(walk) }
	for case let scene as UIWindowScene in UIApplication.shared.connectedScenes { scene.windows.forEach(walk) }
	return found.max { $0.contentSize.height < $1.contentSize.height }
}
#endif
@MainActor enum XPos {
	static let on = UserDefaults.standard.bool(forKey: "XPos")
	static var history: [String: [Double]] = [:]
	static func log(_ text: String) {
		if let f = fopen("/Users/Shared/harelogs/positions.log", "a") { fputs("\(text)\n", f); fclose(f) }
	}
}
struct XStack<C: View>: View {
	@ViewBuilder let content: C
	var body: some View {
		if UserDefaults.standard.string(forKey: "XHold") == "lazy" { LazyVStack(spacing: 12) { content } } else { VStack(spacing: 12) { content } }
	}
}
struct XRows<C: View>: View {
	let inner: Bool
	let targets: Bool
	@ViewBuilder let content: C
	var body: some View {
		if inner { VStack(spacing: 12) { content }.scrollTargetLayout(isEnabled: targets) } else { content }
	}
}
struct XRow: ViewModifier {
	let id: String
	func body(content: Content) -> some View {
		if XPos.on { content.onGeometryChange(for: Double.self) { Double($0.frame(in: .scrollView).minY) } action: { XPos.history[id, default: []].append($0) } } else { content }
	}
}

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
					onReviewConsent: { showsAIConsent = true },
					onShowSettings: { showsSettings.toggle() }
				)
				.id(agent.id)
			} else if noOrganization {
				ContentUnavailableView(
					"No Organization Selected", systemImage: "building.2",
					description: Text("Select an organization to open this agent.")
				)
			} else {
				ChatLoadingMascot(agentID: agent.id, line: "Connecting…")
			}
		}
		.navigationTitle(agent.name)
		#if os(iOS)
			.navigationBarTitleDisplayMode(.inline)
		#endif
		// Inside a conversation, active actions (Settings, Call, attention states) outrank tab switching.
		.duoPrefersToolbarItemsInVerticalBar()
		.task(id: agent.id) {
			let session = model.chatSession(for: agent)
			if let session {
				noOrganization = false
				self.session = session
				offerAIConsentIfNeeded()
				Task { await model.loadPersona(for: agent.id, refresh: true) }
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
			// Half height cut the Agree button off.
			.presentationDetents([.large])
		#else
			// A Mac sheet shrinks a list to one line, which hid the buttons.
			.frame(width: 460, height: 400)
		#endif
	}
}

private struct ChatThread: View {
	private static let bottomAnchorID = "hare-chat-bottom-anchor"
	@Bindable var session: ChatSession
	let agent: Agent
	let aiConsentAcknowledged: Bool
	let onReviewConsent: () -> Void
	let onShowSettings: () -> Void
	@Environment(AppModel.self) private var model
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@ScaledMetric(relativeTo: .body) private var jumpButtonSize: CGFloat = 36
	@State private var showsConnectedApps = false
	@State private var showsContext = false
	@State private var showsElicitations = false
	@State private var showsExport = false
	@State private var speechReader = SpeechReader()
	@State private var replyCompletedTrigger = 0
	/// Whether the thread keeps up with the reply: on at the bottom, off once the member scrolls up.
	@State private var scrollPolicy = ChatScrollController()
	@State private var scrollPosition = ScrollPosition(idType: String.self)
	@State private var window = ChatWindow(step: UserDefaults.standard.string(forKey: "XHold") == "lazy" ? 1000 : 30)
	@State private var growsAbove = false
	@State private var heldFromBottom: Double?
	@State private var lastFromBottom = 0.0
	private var xHold: String { UserDefaults.standard.string(forKey: "XHold") ?? "" }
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
		if session.errorText != nil { return .error }
		switch session.status {
		case .connecting, .reconnecting:
			return .thinking
		case .connected:
			break
		}
		if hasPendingApproval { return .approval }
		if session.isBusy, hasRunningTool { return .tool }
		if session.streaming != nil { return .speaking }
		if session.isBusy { return .thinking }
		return .idle
	}

	private var personaColor: PersonaColor { model.personaColor(for: agent.id) }

	private var hasRunningTool: Bool {
		guard let message = session.shown.last, message.role == .assistant else { return false }
		return message.uiParts.contains { part in
			if case .tool(let tool) = part { return !tool.isFinished && !tool.needsApproval }
			return false
		}
	}

	private var hasPendingApproval: Bool {
		session.shown.contains { message in
			message.uiParts.contains { part in
				if case .tool(let tool) = part { return tool.needsApproval }
				return false
			}
		}
	}

	private var moreNeedsAttention: Bool {
		!session.elicitations.isEmpty || session.mcpServersNeedingActionCount > 0 || session.errorText != nil
	}

	private var contextUsagePercent: Int? {
		guard let window = session.contextWindow, window > 0 else { return nil }
		let used = ContextUsageEstimator.estimateTokens(inTranscript: session.shown)
		return Int((Double(used) / Double(window) * 100).rounded())
	}

	private var retryAction: RetryAction {
		RetryAction(isEnabled: session.canRetry && aiConsentAcknowledged) { Task { await session.retry() } }
	}

	/// Draws the next earlier messages, after fetching them if the session has no more.
	private func showEarlier() async {
		window.hold(in: session.shown)
		if !window.hidesEarlier(in: session.shown) { await session.loadOlder() }
		heldFromBottom = lastFromBottom
		if xHold == "anchor" { growsAbove = true }
		let row = window.visible(in: session.shown).first?.id
		window.extend(in: session.shown)
		if xHold == "row", let row { scrollPosition.scrollTo(id: row, anchor: .top) }
	}

	/// Stops drawing earlier messages the reader has left, and never while they read further up.
	private func trimAtBottom(_ proxy: ScrollViewProxy) {
		guard scrollPolicy.following, scrollPolicy.isNearBottom, !scrollPolicy.isUserScrolling, !hasPendingApproval,
			window.trim(in: session.shown) else { return }
		scrollToBottomWithoutAnimation { proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom) }
	}

	private func scrollToBottomWithoutAnimation(_ action: () -> Void) {
		var transaction = Transaction()
		transaction.disablesAnimations = true
		withTransaction(transaction, action)
	}

	var body: some View {
		let all = session.shown
		let shown = window.visible(in: all)
		let latestID = session.latestID
		let failedID = session.failedMessageID
		// Concrete opaque container so `.safeAreaInset` (Composer), `.toolbar`, and `.sheet` stay
		// attached to a stable host view and never flash the underlying window when `shown` updates.
		ZStack {
			if shown.isEmpty, session.runningSubAgentRuns.isEmpty {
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
							// Scrolls when large text or a short window leaves no room.
							ScrollView {
								// The persona sits above, not in the label's icon: on iPhone the icon slot never draws it.
								VStack(spacing: 0) {
									AgentPersonaView(agentID: agent.id, size: 128, animated: true)
									ContentUnavailableView {
										Text("Say hi to \(agentName)")
											.font(HareTypography.title3.bold())
									} description: {
										Text("Type a message below or pick a starter.")
									} actions: {
										HareAISuggestionsBar(
											suggestions: hareDefaultPromptSuggestions(agentName: agentName),
											layout: .wrapping
										) { suggestion in
											session.draft = suggestion.prompt
											if aiConsentAcknowledged, session.canSendDraft {
												Task { await session.send() }
											}
										}
										.equatable()
										.frame(maxWidth: ChatLayoutMetrics.readableWidth)
									}
								}
								.frame(maxWidth: .infinity)
							}
							.defaultScrollAnchor(.center, for: .alignment)
						} else if session.status != .connected, let error = session.connectionError {
							ContentUnavailableView(
								"Can't Reach the Agent", systemImage: "wifi.exclamationmark",
								description: Text("\(error)\nRetrying…")
							)
						} else if !session.isBusy {
							ChatLoadingMascot(
								agentID: agent.id,
								line: session.status == .connected ? "Loading Conversation…" : "Connecting…")
						}
					}
			} else {
				// Mount the ScrollView only once messages exist so `.defaultScrollAnchor(.bottom, for: .initialOffset)`
				// starts layout from the bottom message instead of burning initial offset on an empty list.
				ScrollViewReader { proxy in
					ScrollView {
						// Not lazy: on iOS 26.5 a lazy stack can guess these rows' heights forever, and scrolling up
						// at large text sizes froze the app. See #1338.
						XStack {
							if window.hidesEarlier(in: all) || session.hasOlder {
								Button {
									Task { await showEarlier() }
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
							} else {
								Text("Start of the conversation")
									.font(.caption)
									.foregroundStyle(.secondary)
									.padding(.top, 8)
							}
							if let error = session.historyError {
								HareInlineErrorView(error)
							}

							XRows(inner: xHold == "targets" || xHold == "targetsTop", targets: scrollPolicy.scrollTargetsEnabled) {
							ForEach(shown) { message in
								if let task = message.taskResult {
									// A task result is a left-aligned card, never a user bubble.
									VStack(alignment: .leading, spacing: HareSpacing.sm) {
										TaskResultCard(task: task, text: message.text)
											.equatable()
										// The reply to a task result can fail before anything is stored.
										if message.id == failedID, let error = session.errorText {
											ReplyFailureView(
												message: error,
												retry: message.id == latestID ? retryAction : nil)
										}
									}
									.id(message.id)
								} else {
									MessageRow(
										message: message,
										time: session.times[message.id],
										queued: session.queuedIDs.contains(message.id),
										streaming: session.streaming?.id == message.id,
										failure: message.id == failedID ? session.errorText : nil,
										retry: message.id == latestID ? retryAction : nil,
										speechReader: speechReader,
										onCancel: { Task { try? await session.cancelQueued(message.id) } },
										onSteer: { Task { await session.steerQueued(message.id) } },
										onReport: { try await model.reportMessage(conversationId: agent.id, messageId: message.id) }
									)
									.equatable()
									.modifier(XRow(id: message.id))
									.id(message.id)
								}
							}
							}

							ChatRunningTasks(session: session, color: personaColor)

							// An approval card asks for itself, so it needs no activity line.
							if session.isBusy, !hasPendingApproval {
								ChatThinkingRow(
									color: personaColor,
									state: session.streaming != nil
										? .speaking : shown.last?.role == .assistant ? .tool : .thinking)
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
						.scrollTargetLayout(isEnabled: scrollPolicy.scrollTargetsEnabled && !xHold.hasPrefix("targets"))
						.frame(maxWidth: ChatLayoutMetrics.readableWidth)
						.frame(maxWidth: .infinity)
					}
					.defaultScrollAnchor(.bottom, for: .initialOffset)
					.defaultScrollAnchor(growsAbove ? .bottom : nil, for: .sizeChanges)
					.onScrollGeometryChange(for: [Double].self) { [Double($0.contentSize.height), Double($0.contentOffset.y)] } action: { old, new in
						if new[0] > old[0] + 500 {
							XPos.log("height \(Int(old[0])) to \(Int(new[0])), offset \(Int(old[1])) to \(Int(new[1]))")
							growsAbove = false
							if xHold == "offset", let held = heldFromBottom { scrollPosition.scrollTo(y: new[0] - held) }
							heldFromBottom = nil
						}
						lastFromBottom = new[0] - new[1]
					}
					.scrollPosition($scrollPosition, anchor: xHold == "targetsTop" ? .top : nil)
					.scrollDismissesKeyboard(.interactively)
					.onScrollPhaseChange { _, phase, _ in
						scrollPolicy.scrollPhaseChanged(
							isUserScrolling: phase == .tracking || phase == .interacting || phase == .decelerating)
						if phase == .idle { trimAtBottom(proxy) }
					}
					.onScrollGeometryChange(for: ChatScrollMetrics.self) { geometry in
						// `visibleRect` reaches behind the composer and keyboard, so a short reply under them
						// would read as already at the bottom.
						ChatScrollMetrics(
							contentHeight: Double(geometry.contentSize.height),
							visibleMaxY: Double(geometry.visibleRect.maxY - geometry.contentInsets.bottom),
							visibleHeight: Double(
								geometry.visibleRect.height - geometry.contentInsets.top - geometry.contentInsets.bottom)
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
						// The stack isn't lazy, so the button appearing says nothing about being in view. Its visibility
						// isn't enough either: that can change before the scroll state does, or not at all between pages.
						let canLoad = session.hasThread && !session.isLoadingOlder
							&& (window.hidesEarlier(in: session.shown) || session.hasOlder)
						if scrollPolicy.reachedTop(from: old, to: new, canLoad: canLoad) { Task { await showEarlier() } }
					}
					.onChange(of: session.hasThread, initial: true) { _, hasThread in
						if hasThread { window.hold(in: session.shown) }
					}
					.onChange(of: scrollPolicy.scrollTargetsEnabled, initial: true) { _, isAway in
						session.readerIsAway = isAway
					}
					.onChange(of: session.streaming) { _, reply in
						trimAtBottom(proxy)
						if scrollPolicy.following, reply != nil, scrollPolicy.isBelowBottom {
							scrollToBottomWithoutAnimation {
								proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
							}
						}
					}
					.onChange(of: shown.last?.id, initial: true) { previous, id in
						let wasFollowing = scrollPolicy.following
						trimAtBottom(proxy)
						if session.hasThread { window.hold(in: session.shown) }
						if scrollPolicy.latestMessageChanged(
							previousID: previous, newID: id, isUserMessage: shown.last?.countsAsUserMessage ?? false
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
										.font(HareTypography.body.weight(.semibold))
										.frame(width: jumpButtonSize, height: jumpButtonSize)
								}
								.hareFloatingButtonStyle()
								.shadow(radius: 4, y: 2)
								.padding()
								.accessibilityLabel("Jump to bottom")
								.accessibilityHint("Scrolls to the latest message")
								.transition(reduceMotion ? .opacity : .scale.combined(with: .opacity))
							}
						}
						.animation(HareMotion.animation(.easeInOut(duration: 0.18), reduceMotion: reduceMotion), value: scrollPolicy.isNearBottom)
					}
				}
			}
		}
		.background(.background, ignoresSafeAreaEdges: .all)
		.safeAreaInset(edge: .bottom) {
			VStack(spacing: HareSpacing.xs) {
				if speechReader.speakingMessageID != nil {
					ReadAloudBar { speechReader.stop() }
						.padding(.horizontal)
				}
				ChatComposer(session: session, aiConsentAcknowledged: aiConsentAcknowledged)
					.environment(\.skillAutocompleteAgentID, agent.id)
			}
			// iOS 26 gives a tap on a button drawn here to the thread behind it, so Send did nothing on an iPad.
			.contentShape(Rectangle())
			.frame(maxWidth: ChatLayoutMetrics.readableWidth)
			.frame(maxWidth: .infinity)
		}
		.onDisappear { speechReader.stop() }
		#if os(iOS)
		.task {
			guard XPos.on else { return }
			try? await Task.sleep(for: .seconds(7))
			guard let scroll = tallestScrollView() else { XPos.log("no scroll view"); return }
			@MainActor func move(to y: Double) async {
				scrollPolicy.scrollPhaseChanged(isUserScrolling: true)
				scroll.contentOffset.y = y
				try? await Task.sleep(for: .milliseconds(60))
				scrollPolicy.scrollPhaseChanged(isUserScrolling: false)
			}
			for load in 1...9 {
				let shown = window.visible(in: session.shown)
				guard window.hidesEarlier(in: session.shown) || session.hasOlder, let row = shown.first?.id, let position = XPos.history[row]?.last else { break }
				let top = -Double(scroll.adjustedContentInset.top)
				let expected = position + Double(scroll.contentOffset.y) - top
				let seen = XPos.history[row]?.count ?? 0
				await move(to: top)
				try? await Task.sleep(for: .seconds(1.5))
				let after = Array(XPos.history[row, default: []].dropFirst(seen))
				XPos.log("load \(load): \(shown.count) to \(window.visible(in: session.shown).count) rows, \(row) expected at \(Int(expected)), ends at \(Int(after.last ?? position)), seen \(after.map { Int($0) })")
			}
			session.draft = "Hi"
			await session.send()
			try? await Task.sleep(for: .seconds(3))
			await move(to: Double(scroll.contentOffset.y) - 600)
			try? await Task.sleep(for: .seconds(1))
			let before = XPos.history.compactMapValues(\.last), counts = XPos.history.mapValues(\.count), height = scroll.contentSize.height
			try? await Task.sleep(for: .seconds(8))
			var most = 0.0
			for (row, position) in before { for p in XPos.history[row, default: []].dropFirst(counts[row] ?? 0) { most = max(most, abs(p - position)) } }
			XPos.log("reading 600 points up for 8 s: reply grew \(Int(scroll.contentSize.height - height)), any row moved at most \(Int(most)), away \(session.readerIsAway)")
			await move(to: Double(scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom) - 100)
			XPos.log("STAGE partial")
			try? await Task.sleep(for: .seconds(8))
			XPos.log("partly visible: away \(session.readerIsAway), following \(scrollPolicy.following)")
			await move(to: Double(scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom))
			try? await Task.sleep(for: .seconds(2))
			XPos.log("back at the bottom: away \(session.readerIsAway), following \(scrollPolicy.following), rows \(window.visible(in: session.shown).count), still replying \(session.isBusy)")
			XPos.log("END")
		}
		#endif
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
		.sheet(isPresented: $showsContext) {
			ChatContextSheet(session: session)
		}
		.sheet(isPresented: $showsElicitations) {
			ElicitationSheetView(session: session)
		}
		.sheet(isPresented: $showsExport) {
			HareAIConversationExportSheet(
				messages: all,
				times: session.times,
				title: agentName
			) {
				showsExport = false
			}
			#if os(macOS)
				.frame(minWidth: 480, minHeight: 460)
			#endif
		}
		.toolbar {
			ToolbarItem(placement: .principal) {
				HStack(spacing: HareSpacing.sm) {
					AgentPersonaView(agentID: agent.id, state: personaState, size: 24)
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
						Label("Connecting", systemImage: "wifi")
					}
				}
				.duoVisibilityPriority(.high)
			}
			// Only agents with voice on (definition and org) take calls, and only after consent.
			if session.voiceEnabled {
				ToolbarItem {
					CallButton(agent: agent, allowBargeIn: session.voiceInterruptOnSpeech)
						.disabled(!aiConsentAcknowledged)
				}
				.duoVisibilityPriority(.high)
			}
			ToolbarItem {
				Menu {
					Button("Settings", systemImage: "gearshape") { onShowSettings() }
						.keyboardShortcut("i", modifiers: [.command, .option])
						.help("Agent Settings")
					Divider()
					Button(
						contextUsagePercent.map { "Context \($0)% Full" } ?? "Context",
						systemImage: "square.stack.3d.up"
					) { showsContext = true }
						.help("Context: Memory & Connected Apps")
					Button("Export", systemImage: "square.and.arrow.up") { showsExport = true }
						.help("Export Conversation")
						.disabled(shown.isEmpty)
					if session.mcpServersNeedingActionCount > 0 {
						Button(connectedAppsTitle, systemImage: "powerplug") { showsConnectedApps = true }
							.help(connectedAppsTitle)
					}
					if !session.elicitations.isEmpty {
						Button(elicitationsTitle, systemImage: "questionmark.bubble") { showsElicitations = true }
							.help(elicitationsTitle)
					}
				} label: {
					ZStack(alignment: .topTrailing) {
						Label("More", systemImage: "ellipsis.circle")
						if moreNeedsAttention {
							Circle()
								.fill(HareColors.accent)
								.frame(width: 10, height: 10)
								.offset(x: 6, y: -6)
								.accessibilityHidden(true)
						}
					}
				}
				.accessibilityLabel(moreNeedsAttention ? "More, needs attention" : "More")
				.accessibilityIdentifier("chatMoreMenu")
			}
			.duoVisibilityPriority(.high)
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

