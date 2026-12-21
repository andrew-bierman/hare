import HareKit
import SwiftUI

/// Placeholder until S2 renders `UIMessage` parts over the agent WebSocket.
struct ChatView: View {
	let agent: Agent

	var body: some View {
		ContentUnavailableView(
			agent.name,
			systemImage: "bubble.left.and.text.bubble.right",
			description: Text("Chat arrives in S2.")
		)
		.navigationTitle(agent.name)
	}
}

#Preview {
	ChatView(agent: StubHareClient.sampleAgents["org_personal"]![0])
}
