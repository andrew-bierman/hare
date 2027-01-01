import HareKit
import HareUI
import SwiftUI

/// Something to do to an agent as a whole, asked for from a row, its menu or the archived list.
enum AgentAction: Equatable {
	case pause(Agent)
	case resume(Agent)
	case archive(Agent)
	case restore(Agent)
	case delete(Agent)
}

extension View {
	/// Carries out `action`: at once, except deleting, which asks first.
	func agentLifecycle(_ action: Binding<AgentAction?>) -> some View {
		modifier(AgentLifecycle(action: action))
	}
}

private struct AgentLifecycle: ViewModifier {
	@Binding var action: AgentAction?
	@Environment(AppModel.self) private var model
	@State private var deleting: Agent?
	@State private var failure: String?
	@State private var successCount = 0

	func body(content: Content) -> some View {
		content
			.onChange(of: action) { _, next in
				guard let next else { return }
				action = nil
				if case .delete(let agent) = next { deleting = agent } else { perform(next) }
			}
			.hareSensoryFeedback(.success, trigger: successCount)
			.alert(
				"Delete \(deleting?.name ?? "this agent")?",
				isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
				presenting: deleting
			) { agent in
				Button("Delete Agent", role: .destructive) { perform(.delete(agent)) }
				Button("Cancel", role: .cancel) {}
			} message: { _ in
				Text(
					"This removes the agent, its settings, chats, files, schedules, webhooks and workflows. Usage and billing history stay. This cannot be undone. To keep them, archive the agent instead."
				)
			}
			.alert(
				"Couldn't Update Agent",
				isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
			) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(failure ?? "")
			}
	}

	private func perform(_ action: AgentAction) {
		guard let orgID = model.selectedOrgID else { return }
		Task {
			do {
				switch action {
				case .pause(let agent):
					_ = try await model.client.setAgentPaused(orgId: orgID, agentId: agent.id, paused: true)
				case .resume(let agent):
					_ = try await model.client.setAgentPaused(orgId: orgID, agentId: agent.id, paused: false)
				case .archive(let agent):
					_ = try await model.client.setAgentArchived(orgId: orgID, agentId: agent.id, archived: true)
				case .restore(let agent):
					_ = try await model.client.setAgentArchived(orgId: orgID, agentId: agent.id, archived: false)
				case .delete(let agent):
					_ = try await model.client.deleteAgent(orgId: orgID, agentId: agent.id)
				}
				successCount += 1
				await model.loadAgents()
			} catch {
				failure = error.localizedDescription
			}
		}
	}
}

/// The items behind an agent's "more" button and its long-press menu.
struct AgentMenuItems: View {
	let agent: Agent
	@Binding var settings: Agent?
	@Binding var action: AgentAction?
	@Environment(AppModel.self) private var model
	@Environment(\.supportsMultipleWindows) private var supportsMultipleWindows
	@Environment(\.openWindow) private var openWindow

	var body: some View {
		let paused = agent.status == .suspended
		if supportsMultipleWindows {
			Button("Open in New Window", systemImage: "macwindow.badge.plus") {
				openWindow(id: "agent", value: agent.id)
			}
		}
		Button("Settings", systemImage: "gearshape") { settings = agent }
		if model.canManageAgents {
			Button(paused ? "Resume agent" : "Pause agent", systemImage: paused ? "play.circle" : "pause.circle") {
				action = paused ? .resume(agent) : .pause(agent)
			}
			Button("Archive agent", systemImage: "archivebox") { action = .archive(agent) }
			Button("Delete agent", systemImage: "trash", role: .destructive) { action = .delete(agent) }
		}
		Button("Copy Agent ID", systemImage: "doc.on.doc") { Pasteboard.copy(agent.id) }
	}
}

/// An agent in a list: the row that opens its chat, a visible "more" button, swipe actions and the
/// same menu on long press.
struct AgentListItemRow: View {
	let agent: Agent
	@Binding var settings: Agent?
	@Binding var action: AgentAction?
	@Environment(AppModel.self) private var model
	/// Keeps the button clear of the row's own chevron, which grows with the text.
	@ScaledMetric(relativeTo: .body) private var chevronRoom = HareSpacing.sm

	var body: some View {
		let paused = agent.status == .suspended
		NavigationLink(value: agent.id) {
			AgentRow(agent: agent)
				.equatable()
				.frame(maxWidth: .infinity, alignment: .leading)
				// Room for the button laid over the row.
				.padding(.trailing, 44 + chevronRoom)
		}
		.accessibilityLabel(agent.name)
		.accessibilityValue(agent.modelId ?? "No version yet")
		.overlay(alignment: .trailing) {
			AgentMoreButton(name: agent.name) {
				AgentMenuItems(agent: agent, settings: $settings, action: $action)
			}
			.hareIconControlTextSize()
			.padding(.trailing, chevronRoom)
		}
		.swipeActions(edge: .trailing, allowsFullSwipe: false) {
			if model.canManageAgents {
				// Not the destructive role: that takes the row away before the question is answered.
				Button("Delete", systemImage: "trash") { action = .delete(agent) }
					.tint(HareColors.error)
				Button("Archive", systemImage: "archivebox") { action = .archive(agent) }
					.tint(.indigo)
			}
		}
		.swipeActions(edge: .leading, allowsFullSwipe: false) {
			if model.canManageAgents {
				Button(paused ? "Resume" : "Pause", systemImage: paused ? "play.circle" : "pause.circle") {
					action = paused ? .resume(agent) : .pause(agent)
				}
				.tint(paused ? HareColors.success : HareColors.warning)
			}
			Button("Settings", systemImage: "gearshape") { settings = agent }
				.tint(.gray)
		}
		.contextMenu {
			AgentMenuItems(agent: agent, settings: $settings, action: $action)
		}
	}
}

struct AgentMoreButton<Items: View>: View {
	let name: String
	@ViewBuilder let items: Items

	var body: some View {
		Menu {
			items
		} label: {
			Label("More actions for \(name)", systemImage: "ellipsis")
				.labelStyle(.iconOnly)
				.frame(minWidth: 44, minHeight: 44)
				.contentShape(.rect)
		}
		.menuIndicator(.hidden)
		.buttonStyle(.borderless)
		.fixedSize()
	}
}

/// The organization's archived agents: put one back, or delete it for good.
struct ArchivedAgentsView: View {
	@Environment(AppModel.self) private var model
	@Environment(\.dismiss) private var dismiss
	@State private var action: AgentAction?

	var body: some View {
		NavigationStack {
			List(model.archivedAgents) { agent in
				HStack(spacing: HareSpacing.sm) {
					AgentRow(agent: agent, isArchived: true)
					Spacer(minLength: 0)
					if model.canManageAgents {
						Button("Restore") { action = .restore(agent) }
							.buttonStyle(.bordered)
							.accessibilityLabel("Restore \(agent.name)")
						AgentMoreButton(name: agent.name) {
							Button("Delete agent", systemImage: "trash", role: .destructive) {
								action = .delete(agent)
							}
						}
					}
				}
				.swipeActions(edge: .trailing, allowsFullSwipe: false) {
					if model.canManageAgents {
						Button("Delete", systemImage: "trash") { action = .delete(agent) }
							.tint(HareColors.error)
						Button("Restore", systemImage: "arrow.uturn.backward") { action = .restore(agent) }
							.tint(.indigo)
					}
				}
			}
			.overlay {
				if model.archivedAgents.isEmpty {
					ContentUnavailableView(
						"No Archived Agents", systemImage: "archivebox",
						description: Text("Archiving hides an agent and keeps everything in it."))
				}
			}
			.navigationTitle("Archived")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
				}
			}
			.agentLifecycle($action)
		}
		#if os(macOS)
			.frame(minWidth: 420, minHeight: 360)
		#endif
	}
}
