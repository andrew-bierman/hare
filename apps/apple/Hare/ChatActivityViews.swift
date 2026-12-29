import HareKit
import HareUI
import SwiftUI

struct ActivityGroupRow: View {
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
struct ChatToolRow: View {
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

struct StatusBadge: View {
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

struct PartView: View {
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
			ChatToolRow(tool: tool)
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

struct JSONBlock: View {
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

