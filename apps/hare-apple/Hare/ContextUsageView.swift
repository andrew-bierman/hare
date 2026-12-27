import HareKit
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
			HStack(spacing: 5) {
				ZStack {
					Circle()
						.stroke(.quaternary, lineWidth: 2)
					Circle()
						.trim(from: 0, to: fraction)
						.stroke(fraction > 0.85 ? Color.orange : Color.accentColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
						.rotationEffect(.degrees(-90))
				}
				.frame(width: 16, height: 16)
				Text(percentText)
					.font(.caption.monospacedDigit())
					.foregroundStyle(.secondary)
			}
			.padding(.horizontal, 6)
			.padding(.vertical, 4)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.accessibilityLabel("Context window usage: \(percentText)")
		.help("Context window usage")
		.popover(isPresented: $isPresented) {
			VStack(alignment: .leading, spacing: 10) {
				HStack {
					Text(percentText)
						.font(.subheadline.weight(.semibold))
					Spacer()
					Text("\(usedTokens.formatted(.number.notation(.compactName))) / \(maxTokens.formatted(.number.notation(.compactName)))")
						.font(.caption.monospaced())
						.foregroundStyle(.secondary)
				}
				ProgressView(value: fraction)
					.tint(fraction > 0.85 ? .orange : .accentColor)

				if modelLabel != nil || compactAfterTokens != nil {
					Divider()
					VStack(alignment: .leading, spacing: 4) {
						if let modelLabel {
							LabeledContent("Model", value: modelLabel)
								.font(.caption)
						}
						if let compactAfterTokens {
							LabeledContent("Auto-compact", value: compactAfterTokens.formatted(.number.notation(.compactName)))
								.font(.caption)
						}
					}
				}
			}
			.padding(12)
			.frame(minWidth: 220)
		}
	}
}
