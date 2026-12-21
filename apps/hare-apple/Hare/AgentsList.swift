import HareKit
import SwiftUI

/// The selected org's agents, searchable. Rows push the chat (iPhone) or select it (split view).
struct AgentsList: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@State private var query = ""
	@State private var settingsAgent: Agent?

	private var shown: [Agent] {
		let query = query.trimmingCharacters(in: .whitespaces)
		guard !query.isEmpty else { return model.agents }
		return model.agents.filter {
			$0.name.localizedStandardContains(query) || ($0.modelId ?? "").localizedStandardContains(query)
		}
	}

	var body: some View {
		List(selection: selection) {
			ForEach(shown) { agent in
				NavigationLink(value: agent.id) {
					AgentRow(agent: agent)
				}
				.agentActions(agent, settings: $settingsAgent)
			}
		}
		.navigationTitle("Agents")
		.searchable(text: $query, prompt: "Search Agents")
		.refreshable { await model.refresh() }
		.overlay {
			if model.agents.isEmpty {
				ContentUnavailableView(
					"No Agents", systemImage: "person.crop.circle.badge.questionmark",
					description: Text("Agents you create on the web show up here.")
				)
			} else if shown.isEmpty {
				ContentUnavailableView.search(text: query)
			}
		}
		.sheet(item: $settingsAgent) { agent in
			AgentSettingsView(agent: agent, session: nil)
		}
	}
}

struct AgentRow: View {
	let agent: Agent

	var body: some View {
		Label {
			Text(agent.name)
			Text(agent.modelId ?? "No version yet")
			if agent.status == .suspended {
				Text("Suspended")
			}
		} icon: {
			Image(systemName: agent.status == .active ? "person.crop.circle" : "pause.circle")
		}
	}
}

extension View {
	/// Swipe actions and a context menu for an agent row: settings and copy ID.
	func agentActions(_ agent: Agent, settings: Binding<Agent?>) -> some View {
		self
			.swipeActions(edge: .trailing) {
				Button("Settings", systemImage: "gearshape") { settings.wrappedValue = agent }
					.tint(.gray)
			}
			.contextMenu {
				Button("Settings", systemImage: "gearshape") { settings.wrappedValue = agent }
				Button("Copy Agent ID", systemImage: "doc.on.doc") { Pasteboard.copy(agent.id) }
			}
	}
}

enum Pasteboard {
	static func copy(_ string: String) {
		#if os(macOS)
			NSPasteboard.general.clearContents()
			NSPasteboard.general.setString(string, forType: .string)
		#else
			UIPasteboard.general.string = string
		#endif
	}
}
