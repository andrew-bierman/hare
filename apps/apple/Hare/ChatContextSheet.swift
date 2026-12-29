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
			.toolbar {
				ToolbarItem(placement: .principal) {
					Picker("Context section", selection: $selectedTab) {
						ForEach(Tab.allCases) { tab in
							Text(tab.rawValue).tag(tab)
						}
					}
					.pickerStyle(.segmented)
					.labelsHidden()
					.frame(maxWidth: 260)
				}
				ToolbarItem(placement: .confirmationAction) {
					Button("Done") { dismiss() }
				}
			}
		}
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 380)
		#endif
	}
}
