import HareKit
import SwiftUI

/// An agent's run state as one line: an icon that moves while the agent works, and its title.
struct RunStateLabel: View {
	let state: AgentRunState

	var body: some View {
		Label {
			Text(state.title)
		} icon: {
			Image(systemName: state.systemImage)
				.symbolEffect(.pulse, isActive: state.isWorking)
				.foregroundStyle(tint)
		}
		.accessibilityElement(children: .combine)
	}

	private var tint: Color {
		switch state {
		case .working: .accentColor
		case .needsApproval, .unreachable: .orange
		case .failed: .red
		case .idle: .green
		case .connecting, .awaitingReply: .secondary
		}
	}
}

extension AttributedString {
	/// Inline markdown with its line breaks kept, or the source when it doesn't parse.
	init(inlineMarkdown source: String) {
		self = (try? AttributedString(
			markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
	}
}
