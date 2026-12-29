import HareKit
import HareSettingsKit
import HareUI
import SwiftUI

/// Browses free remote MCP servers from the Official MCP Registry and curated defaults,
/// with instant source/auth filtering, capacity indicator, and sensory feedback.
struct McpCatalogSheet: View {
	enum Filter: String, CaseIterable, Identifiable {
		case all = "All"
		case curated = "Curated"
		case community = "Community"
		case noAuth = "No Sign-In"
		var id: String { rawValue }
	}

	let client: any HareClient
	let model: SpecSettingsModel
	@Environment(\.dismiss) private var dismiss
	@State private var query = ""
	@State private var filter: Filter = .all
	@State private var entries: [McpCatalogEntry] = []
	@State private var degraded = false
	@State private var isLoading = false
	@State private var error: String?
	@State private var addedFeedbackCount = 0

	private var filteredEntries: [McpCatalogEntry] {
		entries.filter { entry in
			switch filter {
			case .all:
				true
			case .curated:
				entry.source == "curated"
			case .community:
				entry.source != "curated"
			case .noAuth:
				entry.requiresAuth != true
			}
		}
	}

	var body: some View {
		NavigationStack {
			List {
				if degraded {
					Section {
						Label(
							"Official MCP Registry is unreachable; showing curated servers.",
							systemImage: "wifi.exclamationmark"
						)
						.font(.footnote)
						.foregroundStyle(.secondary)
					}
				}
				if !entries.isEmpty {
					Section {
						Picker("Filter", selection: $filter) {
							ForEach(Filter.allCases) { option in
								Text(option.rawValue).tag(option)
							}
						}
						.pickerStyle(.segmented)
						.labelsHidden()
					}
				}
				if let error {
					Section {
						HareInlineErrorView(error) {
							Task { await loadCatalog() }
						}
					}
				} else if isLoading && entries.isEmpty {
					Section {
						ForEach(0..<4, id: \.self) { _ in
							HareSkeletonPlaceholder {
								VStack(alignment: .leading, spacing: HareSpacing.xs) {
									Text("MCP Server Name")
										.font(HareTypography.headline)
									Text("Description of the remote MCP server")
										.font(HareTypography.subheadline)
								}
								.padding(.vertical, HareSpacing.xs)
							}
						}
					}
				} else if entries.isEmpty {
					ContentUnavailableView.search(text: query)
				} else if filteredEntries.isEmpty {
					ContentUnavailableView {
						Label("No Matching Servers", systemImage: "line.3.horizontal.decrease.circle")
					} description: {
						Text("No servers in the current results match \"\(filter.rawValue)\".")
					} actions: {
						Button("Clear Filter") { filter = .all }
					}
				} else {
					Section {
						ForEach(filteredEntries) { entry in
							McpCatalogRow(
								entry: entry,
								isAdded: model.configuredMcpUrls.contains(entry.url),
								isAtCapacity: model.configuredMcpUrls.count >= 10
							) {
								model.addMcpServer(entry)
								addedFeedbackCount += 1
							}
							.equatable()
						}
					} footer: {
						Text("\(model.configuredMcpUrls.count) of 10 MCP servers configured on this agent.")
							.font(HareTypography.footnote)
							.foregroundStyle(HareColors.secondaryLabel)
					}
				}
			}
			.searchable(text: $query, prompt: "Search MCP servers")
			.navigationTitle("MCP Catalog")
			.hareSensoryFeedback(.selection, trigger: filter)
			.hareSensoryFeedback(.success, trigger: addedFeedbackCount)
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
				}
			}
			// Lone dismissal button in a searchable sheet: horizontal chrome costs less space than a vertical rail.
			.duoDisablesVerticalToolbar()
			.task(id: query) {
				let clock = ContinuousClock()
				try? await clock.sleep(for: .milliseconds(250))
				guard !Task.isCancelled else { return }
				await loadCatalog()
			}
		}
	}

	private func loadCatalog() async {
		isLoading = true
		defer { isLoading = false }
		do {
			let response = try await client.mcpCatalog(query: query, limit: 24)
			entries = response.entries
			degraded = response.degraded
			error = nil
		} catch {
			self.error = error.localizedDescription
		}
	}
}

private struct McpCatalogRow: View, Equatable {
	let entry: McpCatalogEntry
	let isAdded: Bool
	let isAtCapacity: Bool
	let onAdd: () -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.entry == rhs.entry
			&& lhs.isAdded == rhs.isAdded
			&& lhs.isAtCapacity == rhs.isAtCapacity
	}

	var body: some View {
		HStack(alignment: .top, spacing: HareSpacing.md) {
			VStack(alignment: .leading, spacing: HareSpacing.xs) {
				HStack(spacing: HareSpacing.xs) {
					Text(entry.title).font(HareTypography.headline)
					HareBadge(
						entry.source == "curated" ? "Curated" : "Community",
						tone: entry.source == "curated" ? .info : .neutral
					)
					if entry.requiresAuth == true {
						HareBadge("Sign-in required", tone: .warning)
					}
				}
				if !entry.description.isEmpty {
					Text(entry.description)
						.font(HareTypography.subheadline)
						.foregroundStyle(HareColors.secondaryLabel)
						.lineLimit(2)
				}
				Text(entry.url)
					.font(HareTypography.caption.monospaced())
					.foregroundStyle(HareColors.tertiaryLabel)
					.lineLimit(1)
				if !entry.headers.isEmpty {
					Text("Headers: \(entry.headers.map(\.name).joined(separator: ", "))")
						.font(HareTypography.caption)
						.foregroundStyle(HareColors.secondaryLabel)
				}
			}
			Spacer(minLength: HareSpacing.sm)
			Button(isAdded ? "Added" : "Add", action: onAdd)
				.buttonStyle(.bordered)
				.disabled(isAdded || isAtCapacity)
		}
		.padding(.vertical, HareSpacing.xs)
	}
}
