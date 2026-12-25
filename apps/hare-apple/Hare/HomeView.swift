import HareKit
import SwiftUI

/// The org at a glance, like hare-web's Home: who you are in it, spend, and its agents.
struct HomeView: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@State private var settingsAgent: Agent?
	@State private var isInitialLoad = true

	private var isLoadingInitialAgents: Bool {
		isInitialLoad && model.agents.isEmpty && model.errorMessage == nil
	}

	var body: some View {
		List(selection: selection) {
			if let org = model.selectedOrg {
				Section {
					LabeledContent("Organization", value: org.name)
					LabeledContent("Your Role", value: org.role.rawValue.capitalized)
				}
			}
			Section {
				// `/api/v1` has no balance or spend endpoint yet; the web Usage page has both.
				Link(destination: model.webURL.appending(path: "usage")) {
					Label("Balance and Today's Spend", systemImage: "creditcard")
				}
			} header: {
				Text("Spend")
			} footer: {
				Text("Opens Usage on the web.")
			}
			Section("Agents") {
				ForEach(model.agents) { agent in
					NavigationLink(value: agent.id) {
						AgentRow(agent: agent)
					}
					.agentActions(agent, settings: $settingsAgent)
				}
				if isLoadingInitialAgents {
					HStack(spacing: 8) {
						ProgressView().controlSize(.small)
						Text("Loading agents…")
							.foregroundStyle(.secondary)
					}
					.frame(maxWidth: .infinity, alignment: .center)
					.padding(.vertical, 4)
				} else if model.agents.isEmpty {
					Text("No agents yet. Create one on the web.")
						.foregroundStyle(.secondary)
				}
			}
		}
		.navigationTitle("Home")
		.refreshable { await model.refresh() }
		.toolbar {
			ToolbarItem {
				Menu("Organization", systemImage: "building.2") { OrgPicker() }
					.disabled(model.orgs.count < 2)
			}
		}
		.task(id: model.selectedOrgID) {
			guard model.agents.isEmpty else {
				isInitialLoad = false
				return
			}
			guard model.selectedOrgID != nil else { return }
			await model.loadAgents()
			isInitialLoad = false
		}
		.onChange(of: model.agents.isEmpty) { _, isEmpty in
			if !isEmpty { isInitialLoad = false }
		}
		.sheet(item: $settingsAgent) { agent in
			AgentSettingsView(agent: agent, session: nil)
		}
	}
}
