import HareKit
import HareUI
import SwiftUI

/// The one centred loading state for the chat: a mascot and a short line, used both before a
/// session exists and while an empty thread loads, so opening a chat never jumps layout.
struct ChatLoadingMascot: View {
	let agentID: Agent.ID
	let state: PersonaState
	let line: String

	var body: some View {
		VStack(spacing: HareSpacing.md) {
			AgentPersonaView(agentID: agentID, state: state, size: 96)
			Text(line)
				.font(HareTypography.callout)
				.foregroundStyle(HareColors.secondaryLabel)
		}
		.frame(maxWidth: .infinity, maxHeight: .infinity)
		.accessibilityLabel(line)
	}
}
