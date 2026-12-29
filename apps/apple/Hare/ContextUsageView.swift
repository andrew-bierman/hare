import HareKit
import HareUI
import SwiftUI

/// Rough token estimate (~4 chars/token) for the active verbatim context window, matching `estimateContextTokens` on web.
enum ContextUsageEstimator {
	static func estimateTokens(in messages: [UIMessage]) -> Int {
		var chars = 0
		for message in messages {
			for part in message.uiParts {
				switch part {
				case .text(let text, _), .reasoning(let text, _):
					chars += text.count
				case .tool(let tool):
					if let input = tool.input { chars += input.prettyString.count }
					if let output = tool.output { chars += output.prettyString.count }
					if let errorText = tool.errorText { chars += errorText.count }
				default:
					break
				}
			}
		}
		return (chars + 3) / 4
	}

	static func recentWindow(from messages: [UIMessage]) -> [UIMessage] {
		guard let lastSummary = messages.lastIndex(where: { $0.id.hasPrefix(ChatSession.summaryPrefix) }) else {
			return messages
		}
		return Array(messages[(lastSummary + 1)...])
	}
}

/// Compact context-window ring + popover showing estimated token usage, model capacity, and auto-compact threshold.
struct ContextUsageButton: View {
	let usedTokens: Int
	let maxTokens: Int
	let modelLabel: String?
	let compactAfterTokens: Int?
	@State private var isPresented = false

	private var fraction: Double {
		guard maxTokens > 0 else { return 0 }
		return min(1, Double(usedTokens) / Double(maxTokens))
	}

	private var percentText: String {
		fraction.formatted(.percent.precision(.fractionLength(0...1)))
	}

	var body: some View {
		Button {
			isPresented.toggle()
		} label: {
			adaptiveLabel
		}
		.buttonStyle(.plain)
		.accessibilityLabel("Context window usage: \(percentText)")
		.accessibilityHint("Shows estimated token usage, model capacity, and auto-compact threshold.")
		.accessibilityIdentifier("contextUsageButton")
		.help("Context window usage")
		.popover(isPresented: $isPresented) {
			VStack(alignment: .leading, spacing: HareSpacing.sm) {
				HStack {
					Text(percentText)
						.font(HareTypography.subheadline.weight(.semibold))
					Spacer()
					Text("\(usedTokens.formatted(.number.notation(.compactName))) / \(maxTokens.formatted(.number.notation(.compactName)))")
						.font(HareTypography.caption.monospacedDigit())
						.foregroundStyle(.secondary)
				}
				ProgressView(value: fraction)
					.tint(fraction > 0.85 ? HareColors.warning : HareColors.accent)
					.accessibilityLabel("Context window usage")
					.accessibilityValue("\(percentText), \(usedTokens) of \(maxTokens) tokens")

				if modelLabel != nil || compactAfterTokens != nil {
					Divider()
					VStack(alignment: .leading, spacing: HareSpacing.xs) {
						if let modelLabel {
							LabeledContent("Model", value: modelLabel)
								.font(HareTypography.caption)
						}
						if let compactAfterTokens {
							LabeledContent("Auto-compact", value: compactAfterTokens.formatted(.number.notation(.compactName)))
								.font(HareTypography.caption)
						}
					}
				}
			}
			.padding(HareSpacing.md)
			.frame(minWidth: 220)
		}
	}

	@ViewBuilder
	private var adaptiveLabel: some View {
		#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
			if #available(iOS 27.1, *) {
				ContextUsageAdaptiveLabel(fraction: fraction, percentText: percentText)
			} else {
				ContextUsageLabel(fraction: fraction, percentText: percentText, compact: false)
			}
		#else
			ContextUsageLabel(fraction: fraction, percentText: percentText, compact: false)
		#endif
	}
}

#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
	@available(iOS 27.1, *)
	private struct ContextUsageAdaptiveLabel: View {
		let fraction: Double
		let percentText: String
		@Environment(\.toolbarVerticalEdge) private var toolbarVerticalEdge

		var body: some View {
			// When a vertical bar is supported, drop the horizontal percentage label so the ring fits cleanly
			// alongside symbol controls; VoiceOver and the popover still report the exact percentage.
			ContextUsageLabel(fraction: fraction, percentText: percentText, compact: toolbarVerticalEdge != nil)
		}
	}
#endif

private struct ContextUsageLabel: View {
	let fraction: Double
	let percentText: String
	let compact: Bool

	private var ringSize: CGFloat { compact ? 20 : 16 }

	var body: some View {
		HStack(spacing: 5) {
			ZStack {
				Circle()
					.stroke(.quaternary, lineWidth: 2)
				Circle()
					.trim(from: 0, to: fraction)
					.stroke(fraction > 0.85 ? HareColors.warning : HareColors.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
					.rotationEffect(.degrees(-90))
			}
			.frame(width: ringSize, height: ringSize)
			.accessibilityHidden(true)
			if !compact {
				Text(percentText)
					.font(HareTypography.caption.monospacedDigit())
					.foregroundStyle(.secondary)
			}
		}
		.padding(.horizontal, compact ? HareSpacing.xs : 6)
		.padding(.vertical, HareSpacing.xs)
		.contentShape(Rectangle())
	}
}
