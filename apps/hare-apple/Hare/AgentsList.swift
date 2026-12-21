import HareKit
import SwiftUI

struct AgentsList: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		@Bindable var model = model
		List(model.agents, selection: $model.selectedAgentID) { agent in
			VStack(alignment: .leading) {
				Text(agent.name)
				Text(agent.modelId ?? "No version yet")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
		.navigationTitle("Agents")
		.overlay {
			if model.agents.isEmpty {
				ContentUnavailableView("No Agents", systemImage: "person.crop.circle.badge.questionmark")
			}
		}
	}
}
