import HareKit
import HareUI
import SwiftUI

struct ActivityGroupRow: View, Equatable {
	let group: ActivityGroup
	@State private var isExpanded = false
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	@Environment(\.layoutDirection) private var layoutDirection
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.group == rhs.group
	}

	var body: some View {
		let _ = xcount("pill")
		DisclosureGroup(isExpanded: $isExpanded) {
			activityItems
				.padding(.top, HareSpacing.xs)
		} label: {
			Label(group.title, systemImage: group.symbolName)
				.font(HareTypography.caption.weight(.medium))
				.foregroundStyle(.secondary)
				.accessibilityLabel(group.title)
		}
		.padding(.horizontal, HareSpacing.sm)
		.padding(.vertical, HareSpacing.sm)
		.modifier(XGlass())
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.3))
		)
		.hareSensoryFeedback(.selection, trigger: isExpanded)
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
			ForEach(Array(group.items.enumerated()), id: \.element.id) { index, item in
				PartView(part: item.part)
					.equatable()
					.frame(maxHeight: .infinity, alignment: .topLeading)
					.cardColumn(index % 2)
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
struct ActivityCardLayout: Layout {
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
				Text("\(UIPart.toolTitle(tool.name)) needs your approval to run.")
					.font(HareTypography.callout)
				HStack {
					Button("Deny", systemImage: "xmark", role: .destructive) { answer(false) }
						.buttonStyle(.bordered)
						.accessibilityHint("Denies this tool call")
					Button("Approve", systemImage: "checkmark") { answer(true) }
						.buttonStyle(.borderedProminent)
						.accessibilityHint("Approves this tool call")
				}
				.disabled(answered || session?.status != .connected)
			} else if let codeRun = tool.codeRun, codeRun.status == .paused {
				PausedCodeRunView(executionId: codeRun.executionId)
			} else if let approved = tool.approved {
				Label(approved ? "Approved" : "Denied", systemImage: approved ? "checkmark.circle" : "xmark.circle")
					.font(HareTypography.caption)
					.foregroundStyle(approved ? HareColors.success : HareColors.secondaryLabel)
			}
		}
		.frame(maxHeight: .infinity, alignment: .topLeading)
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
				AccessibilityNotification.Announcement("\(UIPart.toolTitle(tool.name)) needs your approval to run.").post()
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
				JSONBlock(title: "Arguments", value: action.args ?? .object([:]))
				if let decisionError {
					HareInlineErrorView(decisionError)
				}
				HStack(spacing: HareSpacing.sm) {
					Button("Deny", systemImage: "xmark", role: .destructive) {
						decide(approved: false, seq: nil)
					}
					.buttonStyle(.bordered)
					.accessibilityHint("Denies this code execution request")
					Button("Approve", systemImage: "checkmark") {
						decide(approved: true, seq: action.seq)
					}
					.buttonStyle(.borderedProminent)
					.accessibilityHint("Approves this code execution request")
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


struct XGlass: ViewModifier {
	func body(content: Content) -> some View {
		if xon("XNoGlass") { content.background(.quaternary, in: RoundedRectangle(cornerRadius: HareRadius.md)) } else { content.hareGlassSurface(style: .regular, cornerRadius: HareRadius.md) }
	}
}
