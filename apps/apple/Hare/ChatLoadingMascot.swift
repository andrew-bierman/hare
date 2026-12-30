import HareKit
import HareUI
import SwiftUI

/// The one centred loading state for the chat: the agent, still, and one status line with its activity
/// orb, used both before a session exists and while an empty thread loads, so opening a chat never jumps.
struct ChatLoadingMascot: View {
	let agentID: Agent.ID
	let line: String
	@Environment(AppModel.self) private var model

	var body: some View {
		VStack(spacing: HareSpacing.md) {
			AgentPersonaView(agentID: agentID, size: 96)
			HStack(spacing: HareSpacing.sm) {
				ActivityOrb(color: model.personaColor(for: agentID), state: .thinking)
				Text(line)
					.font(HareTypography.callout)
					.foregroundStyle(HareColors.secondaryLabel)
			}
		}
		.frame(maxWidth: .infinity, maxHeight: .infinity)
		.accessibilityElement(children: .ignore)
		.accessibilityLabel(line)
	}
}
