import HareKit
import HareUI
import SwiftUI

/// In-chat context inspector sheet opened from the chat toolbar, pairing live MCP Apps status
/// with the member's agent memory & token budget editor.
struct ChatContextSheet: View {
	enum Tab: String, CaseIterable, Identifiable {
		case memory = "Memory"
		case apps = "Connected Apps"
		var id: String { rawValue }
	}

	let session: ChatSession
	@Environment(\.dismiss) private var dismiss
	@State private var selectedTab: Tab = .memory
	@State private var isRefreshingApps = false
	@State private var didPickInitialTab = false
	@State private var refreshFeedbackCount = 0

	private var appsTabLabel: String {
		let count = session.mcpServersNeedingActionCount
		return count > 0 ? "Apps (\(count))" : Tab.apps.rawValue
	}

	var body: some View {
		NavigationStack {
			Group {
				switch selectedTab {
				case .memory:
					AgentMemoryEditorForm(session: session, enabled: true, maxTokens: nil)
				case .apps:
					ConnectedAppsListContent(session: session)
				}
			}
			.navigationTitle("Context")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.hareSensoryFeedback(.selection, trigger: selectedTab)
			.hareSensoryFeedback(.impact, trigger: refreshFeedbackCount)
			.onAppear {
				guard !didPickInitialTab else { return }
				didPickInitialTab = true
				if session.mcpServersNeedingActionCount > 0 {
					selectedTab = .apps
				}
			}
			.toolbar {
				ToolbarItem(placement: .principal) {
					Picker("Context section", selection: $selectedTab) {
						Text(Tab.memory.rawValue).tag(Tab.memory)
						Text(appsTabLabel).tag(Tab.apps)
					}
					.pickerStyle(.segmented)
					.labelsHidden()
					.frame(maxWidth: 260)
				}
				if selectedTab == .apps {
					ToolbarItem(placement: .automatic) {
						Button("Refresh", systemImage: "arrow.clockwise") {
							guard !isRefreshingApps else { return }
							isRefreshingApps = true
							refreshFeedbackCount += 1
							Task {
								defer { isRefreshingApps = false }
								async let mcp: Void = session.refreshMcpServers()
								async let sub: Void = session.refreshSubAgentMcpServers()
								_ = await (mcp, sub)
							}
						}
						.disabled(isRefreshingApps || session.status != .connected)
						.accessibilityLabel("Refresh connected apps")
						.accessibilityHint("Reloads connected MCP apps and sub-agent app statuses.")
					}
				}
				ToolbarItem(placement: .confirmationAction) {
					Button("Done") { dismiss() }
						.accessibilityHint("Closes the context sheet.")
				}
			}
		}
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 380)
		#endif
	}
}
