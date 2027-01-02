import HareKit
import HareUI
import SwiftUI

struct ActivityGroupRow: View, Equatable {
	let group: ActivityGroup
	@State private var isExpanded = false

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.group == rhs.group
	}

	var body: some View {
		DisclosureGroup(isExpanded: $isExpanded) {
			VStack(alignment: .leading, spacing: HareSpacing.sm) {
				ForEach(group.items) { item in
					PartView(part: item.part)
						.equatable()
				}
			}
			.padding(.top, HareSpacing.xs)
		} label: {
			Label(group.title, systemImage: group.symbolName)
				.font(HareTypography.caption.weight(.medium))
				.foregroundStyle(.secondary)
				.accessibilityLabel(group.title)
		}
		.hareSensoryFeedback(.selection, trigger: isExpanded)
	}
}

/// A tool call: its input and output, and Approve / Deny while it waits for the member.
struct ChatToolRow: View, Equatable {
	let tool: UIPart.ToolPart
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var answered = false

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.tool == rhs.tool
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			if let sandbox = hareSandboxSnapshot(for: tool) {
				HareAISandboxOutputCard(snapshot: sandbox)
					.equatable()
			} else if let terminal = hareTerminalSnapshot(for: tool) {
				HareAITerminalOutputCard(snapshot: terminal)
					.equatable()
			} else {
				HareAIToolCard(
					part: tool,
					inputText: tool.input?.string ?? tool.input?.prettyString,
					outputText: tool.output?.string ?? tool.output?.prettyString,
					initiallyExpanded: tool.needsApproval || tool.isPausedCodeRun
				)
			}

			// Running runs show with Stop at the end of the thread, not duplicated here.
			ForEach(session?.subAgents.runs(forToolCall: tool.toolCallId).filter { $0.status != .running } ?? []) { run in
				SubAgentRow(run: run)
					.equatable()
			}

			ForEach(session?.asyncTools.runs(forToolCall: tool.toolCallId) ?? []) { run in
				BackgroundRunRow(run: run)
					.equatable()
			}

			if tool.needsApproval {
				Text("\(UIPart.toolHeading(tool.name)) needs your approval to run.")
					.font(HareTypography.callout)
				FullToolName(name: tool.name)
				ApprovalButtons(subject: "this tool call", decide: answer)
					.disabled(answered || session?.status != .connected)
			} else if let codeRun = tool.codeRun, codeRun.status == .paused {
				PausedCodeRunView(executionId: codeRun.executionId)
			} else if let approved = tool.approved {
				Label(approved ? "Approved" : "Denied", systemImage: approved ? "checkmark.circle" : "xmark.circle")
					.font(HareTypography.caption)
					.foregroundStyle(approved ? HareColors.success : HareColors.secondaryLabel)
			}
		}
		.sensoryFeedback(trigger: tool.approved) { _, approved in
			guard let approved else { return nil }
			return approved ? .success : .warning
		}
		.onChange(of: tool.toolCallId) { _, _ in
			answered = false
		}
		.onChange(of: tool.needsApproval || tool.isPausedCodeRun, initial: true) { before, needsAttention in
			guard needsAttention else { return }
			answered = false
			if !before {
				AccessibilityNotification.Announcement("\(UIPart.toolHeading(tool.name)) needs your approval to run.").post()
			}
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

/// A connected app's tool by its full name: two apps can offer tools with the same short one.
private struct FullToolName: View {
	let name: String

	var body: some View {
		if UIPart.isConnectedAppTool(name) {
			Text("Full name: \(name)")
				.font(HareTypography.caption)
				.foregroundStyle(.secondary)
				.textSelection(.enabled)
		}
	}
}

/// Deny and Approve, stacked when large text leaves no room for them side by side.
private struct ApprovalButtons: View {
	let subject: String
	let decide: (Bool) -> Void

	var body: some View {
		ViewThatFits(in: .horizontal) {
			HStack { buttons }
			VStack(alignment: .leading) { buttons }
		}
	}

	@ViewBuilder private var buttons: some View {
		Button("Deny", systemImage: "xmark", role: .destructive) { decide(false) }
			.buttonStyle(.bordered)
			.accessibilityHint("Denies \(subject)")
		Button("Approve", systemImage: "checkmark") { decide(true) }
			.buttonStyle(.borderedProminent)
			.accessibilityHint("Approves \(subject)")
	}
}

/// Inline approval controls for a sandboxed code run paused on a tool call (`tools.codeExecution`).
/// Loads the exact pending arguments from the agent (`pendingExecutions`) so the member approves what will actually run.
struct PausedCodeRunView: View {
	let executionId: String
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var action: PendingCodeAction?
	@State private var isLoading = true
	@State private var isDeciding = false
	@State private var loadError: String?
	@State private var decisionError: String?
	@State private var reloadToken = 0

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			if let action {
				Text("Allow this code to run \(UIPart.toolTitle(action.method))?")
					.font(HareTypography.callout.weight(.medium))
				FullToolName(name: action.method)
				HareAIToolInput(text: (action.args ?? .object([:])).prettyString)
				if let decisionError {
					HareInlineErrorView(decisionError)
				}
				HStack(spacing: HareSpacing.sm) {
					ApprovalButtons(subject: "this code execution request") { approved in
						decide(approved: approved, seq: approved ? action.seq : nil)
					}
					if isDeciding {
						ProgressView().controlSize(.small)
					}
				}
				.disabled(isDeciding || session?.status != .connected)
			} else if isLoading {
				HStack(spacing: HareSpacing.xs) {
					ProgressView().controlSize(.small)
					Text("Loading what this code wants to do…")
						.font(HareTypography.callout)
						.foregroundStyle(.secondary)
				}
			} else if let loadError {
				HareInlineErrorView("Could not load what this code wants to do: \(loadError)", onRetry: {
					reloadToken += 1
				})
				.disabled(isDeciding)
			} else {
				Text("This run is no longer waiting for approval.")
					.font(HareTypography.callout)
					.foregroundStyle(.secondary)
			}
		}
		.padding(.top, HareSpacing.xs)
		.accessibilityIdentifier("pausedCodeRun.\(executionId)")
		.sensoryFeedback(.error, trigger: decisionError) { _, error in
			error != nil
		}
		.sensoryFeedback(.error, trigger: loadError) { _, error in
			error != nil
		}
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

struct PartView: View, Equatable {
	let part: UIPart

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.part == rhs.part
	}

	var body: some View {
		switch part {
		case .text(let text, _):
			MarkdownBlockView(text: text)
				.equatable()
		case .reasoning(let text, let streaming):
			HareAIReasoningDisclosure(summary: text, isStreaming: streaming)
				.hareAIElementsTheme()
		case .tool(let tool):
			ChatToolRow(tool: tool)
				.equatable()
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
					.equatable()
			} else {
				AttachmentPillView(url: url, mediaType: mediaType, filename: filename)
					.equatable()
			}
		case .source(let url, let title):
			InlineCitationChip(url: url, title: title)
				.equatable()
		case .unknown(let type, let raw):
			DisclosureGroup("Unsupported content (\(type.isEmpty ? "untyped" : type))") {
				JSONBlock(title: nil, value: raw)
					.equatable()
			}
		}
	}
}

struct JSONBlock: View, Equatable {
	let title: String?
	let value: JSONValue

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.title == rhs.title && lhs.value == rhs.value
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			if let title {
				Text(title).font(HareTypography.caption).foregroundStyle(.secondary)
			}
			switch value {
			case .object, .array:
				HareAICodeBlock(code: value.prettyString, languageTag: "json", showsLineNumbers: false)
					.equatable()
			default:
				Text(value.string ?? value.prettyString)
					.font(HareTypography.caption.monospaced())
					.textSelection(.enabled)
			}
		}
	}
}

