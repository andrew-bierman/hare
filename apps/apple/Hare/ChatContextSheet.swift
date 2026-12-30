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
					VStack(spacing: 0) {
						if let capacity = session.contextWindow, capacity > 0 {
							ChatContextWindowBar(
								breakdown: ContextUsageEstimator.estimateBreakdown(
									inTranscript: session.shown,
									capacity: capacity
								),
								modelLabel: session.modelLabel,
								compactAfterTokens: session.compactAfterTokens
							)
							.equatable()
						}
						AgentMemoryEditorForm(session: session, enabled: true, maxTokens: nil)
					}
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
					Button("Done", systemImage: "xmark") { dismiss() }
						.accessibilityHint("Closes the context sheet.")
				}
			}
		}
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 380)
		#endif
	}
}

private struct ChatContextWindowBar: View, Equatable {
	let breakdown: ContextUsageBreakdown
	let modelLabel: String?
	let compactAfterTokens: Int?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.breakdown == rhs.breakdown && lhs.modelLabel == rhs.modelLabel
			&& lhs.compactAfterTokens == rhs.compactAfterTokens
	}

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text("Context Window")
					.font(HareTypography.caption.weight(.semibold))
				Text("Tap meter for category breakdown")
					.font(HareTypography.caption2)
					.foregroundStyle(.secondary)
				if let modelLabel {
					Text("Model: \(modelLabel)")
						.font(HareTypography.caption2)
						.foregroundStyle(.secondary)
				}
				if let compactAfterTokens {
					Text("Auto-compact at \(compactAfterTokens.formatted(.number.notation(.compactName))) tokens")
						.font(HareTypography.caption2)
						.foregroundStyle(.secondary)
				}
			}
			Spacer(minLength: HareSpacing.sm)
			HareAIContextMeter(
				system: breakdown.system,
				history: breakdown.history,
				tools: breakdown.tools,
				output: breakdown.output,
				capacity: breakdown.capacity
			)
			.equatable()
		}
		.padding(.horizontal, HareSpacing.lg)
		.padding(.vertical, HareSpacing.sm)
		.hareGlassSurface(style: .regular, cornerRadius: HareRadius.md)
		.padding(.horizontal, HareSpacing.lg)
		.padding(.top, HareSpacing.sm)
	}
}
