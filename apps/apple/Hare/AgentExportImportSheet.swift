import HareKit
import HareUI
import SwiftUI
import UniformTypeIdentifiers

/// Native export/import sheet: copy or share the current agent as portable JSON, and paste or choose
/// an exported JSON file to preview before importing it as a new agent.
struct AgentExportImportSheet: View {
	let orgID: Org.ID
	let agent: Agent

	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss

	@State private var export: AgentExportResponse?
	@State private var exportJSON = ""
	@State private var isLoadingExport = false
	@State private var exportError: String?
	@State private var copiedExport = false

	@State private var importText = ""
	@State private var previewedText = ""
	@State private var preview: AgentImportPreviewResponse?
	@State private var previewInput: JSONValue?
	@State private var previewError: String?
	@State private var isPreviewing = false
	@State private var previewGeneration = 0
	@State private var showsFileImporter = false
	@State private var isImporting = false
	@State private var importError: String?
	@State private var importSuccessCount = 0

	private var trimmedImportText: String {
		importText.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	var body: some View {
		NavigationStack {
			Form {
				exportSection
				importSection
				previewSection
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("Export / Import")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
						.disabled(isImporting)
				}
			}
			.interactiveDismissDisabled(isImporting)
			.hareSensoryFeedback(.success, trigger: copiedExport)
			.hareSensoryFeedback(.success, trigger: importSuccessCount)
			.hareSensoryFeedback(.error, trigger: importError != nil)
			.task(id: copiedExport) {
				guard copiedExport else { return }
				try? await ContinuousClock().sleep(for: .seconds(1.5))
				guard !Task.isCancelled else { return }
				copiedExport = false
			}
			.fileImporter(
				isPresented: $showsFileImporter,
				allowedContentTypes: [.json],
				allowsMultipleSelection: false
			) { result in
				switch result {
				case .success(let urls):
					guard let url = urls.first else { return }
					Task { await loadImportFile(url) }
				case .failure(let error):
					previewError = error.localizedDescription
				}
			}
			.onChange(of: importText) { _, newValue in
				guard newValue != previewedText else { return }
				previewGeneration += 1
				isPreviewing = false
				preview = nil
				previewInput = nil
				previewError = nil
			}
			.alert(
				"Couldn't Import Agent",
				isPresented: Binding(
					get: { importError != nil },
					set: { if !$0 { importError = nil } }
				)
			) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(importError ?? "")
			}
			.task(id: agent.id) { await loadExport() }
		}
		.duoDisablesVerticalToolbar()
		#if os(macOS)
			.frame(minWidth: 520, minHeight: 560)
		#endif
	}

	@ViewBuilder
	private var exportSection: some View {
		Section {
			if isLoadingExport {
				HareSkeletonPlaceholder {
					VStack(alignment: .leading, spacing: HareSpacing.xs) {
						Text("Agent Name")
							.font(HareTypography.body)
						Text("Model and configured tools")
							.font(HareTypography.caption)
					}
					.padding(.vertical, HareSpacing.xs)
				}
			} else if let export {
				LabeledContent("Name", value: export.preview.name)
				LabeledContent("Model", value: export.preview.model.id)
				if !export.preview.tools.isEmpty {
					LabeledContent("Tools", value: export.preview.tools.joined(separator: ", "))
				}
				if export.droppedSubAgents > 0 {
					Label(
						"\(export.droppedSubAgents) sub-agent link(s) were omitted because they belong to another organization.",
						systemImage: "exclamationmark.triangle"
					)
					.font(HareTypography.callout)
					.foregroundStyle(.orange)
				}
				if export.droppedWorkflowAgents > 0 {
					Label(
						"\(export.droppedWorkflowAgents) workflow step agent(s) were omitted because they belong to another organization.",
						systemImage: "exclamationmark.triangle"
					)
					.font(HareTypography.callout)
					.foregroundStyle(.orange)
				}
				if !exportJSON.isEmpty {
					Button(
						copiedExport ? "Copied" : "Copy JSON",
						systemImage: copiedExport ? "checkmark" : "doc.on.doc"
					) {
						Pasteboard.copy(exportJSON)
						copiedExport = true
					}
					.accessibilityHint("Copies the exported agent JSON to the clipboard")
					.accessibilityIdentifier("copyAgentExport")
					ShareLink(item: exportJSON) {
						Label("Share JSON", systemImage: "square.and.arrow.up")
					}
					.accessibilityHint("Shares the exported agent JSON")
					.accessibilityIdentifier("shareAgentExport")
					DisclosureGroup("JSON") {
						HareAICodeBlock(code: exportJSON, languageTag: "json")
							.equatable()
					}
				}
			} else if let exportError {
				HareInlineErrorView(exportError) {
					Task { await loadExport() }
				}
			}
		} header: {
			Text("Export \(agent.name)")
		} footer: {
			Text(
				"Copy or share this JSON to recreate the agent in another organization. Org-specific links and workflow step agents are omitted."
			)
		}
	}

	@ViewBuilder
	private var importSection: some View {
		Section {
			TextField(
				"Exported Agent JSON", text: $importText,
				prompt: Text("Paste exported agent JSON here"), axis: .vertical
			)
			.lineLimit(5...12)
			.font(HareTypography.caption.monospaced())
			.autocorrectionDisabled()
			#if os(iOS)
				.textInputAutocapitalization(.never)
			#endif
			.disabled(isImporting)
			.accessibilityIdentifier("importAgentJSON")
			Button("Choose JSON File…", systemImage: "doc.text") {
				showsFileImporter = true
			}
			.disabled(isPreviewing || isImporting)
			.accessibilityHint("Opens the file picker to select an exported agent JSON file")
			Button("Preview Import", systemImage: "eye") {
				Task { await requestPreview() }
			}
			.disabled(trimmedImportText.isEmpty || isPreviewing || isImporting)
			.accessibilityHint("Validates the JSON and previews the agent before importing")
			.accessibilityIdentifier("previewAgentImport")
			if isPreviewing {
				HareSkeletonPlaceholder {
					VStack(alignment: .leading, spacing: HareSpacing.xs) {
						Text("Checking import…")
							.font(HareTypography.body)
					}
					.padding(.vertical, HareSpacing.xs)
				}
			}
			if let previewError {
				HareInlineErrorView(previewError)
			}
		} header: {
			Text("Import")
		} footer: {
			Text(
				"Import creates a new agent in this organization. It never overwrites an existing one. Preview the resolved definition before applying it."
			)
		}
	}

	@ViewBuilder
	private var previewSection: some View {
		if let preview {
			Section {
				LabeledContent("Name", value: preview.preview.name)
				LabeledContent("Model", value: modelDescription(preview.preview.model))
				if preview.preview.voice.enabled {
					LabeledContent(
						"Voice",
						value:
							"\(preview.preview.voice.ttsModel) / \(preview.preview.voice.sttModel) · \(preview.preview.voice.speaker)"
					)
				}
				if !preview.preview.tools.isEmpty {
					LabeledContent("Tools", value: preview.preview.tools.joined(separator: ", "))
				}
				if !preview.preview.mcpServers.isEmpty {
					ForEach(preview.preview.mcpServers) { server in
						VStack(alignment: .leading, spacing: HareSpacing.xxs) {
							Text("MCP: \(server.name)")
								.font(HareTypography.subheadline)
							Text("\(server.url) (\(server.approval))")
								.font(HareTypography.caption)
								.foregroundStyle(.secondary)
						}
					}
				}
				ForEach(preview.notices.indices, id: \.self) { index in
					let notice = preview.notices[index]
					Label(notice.displayMessage, systemImage: "exclamationmark.triangle")
						.font(HareTypography.callout)
						.foregroundStyle(.orange)
				}
				if app.canManageAgents {
					Button("Import as New Agent", systemImage: "square.and.arrow.down") {
						Task { await applyImport() }
					}
					.disabled(isImporting || previewInput == nil)
					.accessibilityHint("Creates a new agent from this previewed definition")
					.accessibilityIdentifier("confirmAgentImport")
				} else {
					Text("Only organization owners and admins can import agents.")
						.font(HareTypography.callout)
						.foregroundStyle(.secondary)
				}
				if isImporting {
					HStack(spacing: HareSpacing.sm) {
						ProgressView()
						Text("Importing…")
							.font(HareTypography.callout)
							.foregroundStyle(.secondary)
					}
				}
			} header: {
				Text("Import Preview")
			} footer: {
				Text(
					"This creates a new agent in \(app.selectedOrg?.name ?? "this organization"). Existing agents are not changed."
				)
			}
		}
	}

	private func modelDescription(_ model: AgentImportPreviewSummary.Model) -> String {
		model.fallbackId == model.id
			? model.id
			: "\(model.id) (fallback: \(model.fallbackId))"
	}

	@MainActor
	private func loadExport() async {
		guard !isLoadingExport else { return }
		isLoadingExport = true
		exportError = nil
		defer { isLoadingExport = false }
		do {
			let result = try await app.client.exportAgent(orgId: orgID, agentId: agent.id)
			let text = try result.encodedJSONString()
			export = result
			exportJSON = text
			copiedExport = false
		} catch {
			export = nil
			exportJSON = ""
			exportError = error.localizedDescription
		}
	}

	@MainActor
	private func loadImportFile(_ url: URL) async {
		let result: Result<String, any Error> = await Task.detached(priority: .userInitiated) {
			let accessed = url.startAccessingSecurityScopedResource()
			defer { if accessed { url.stopAccessingSecurityScopedResource() } }
			do {
				let data = try Data(contentsOf: url)
				guard let text = String(data: data, encoding: .utf8) else {
					return .failure(ImportFileError.invalidUTF8)
				}
				return .success(text)
			} catch {
				return .failure(error)
			}
		}.value

		switch result {
		case .success(let text):
			previewGeneration += 1
			isPreviewing = false
			preview = nil
			previewInput = nil
			previewError = nil
			previewedText = text
			importText = text
			await requestPreview()
		case .failure(let error):
			preview = nil
			previewInput = nil
			previewError = error.localizedDescription
		}
	}

	@MainActor
	private func requestPreview() async {
		let rawText = importText
		guard !trimmedImportText.isEmpty else {
			previewError = "Paste exported agent JSON or choose a file first."
			return
		}
		guard let parsed = JSONValue.parse(rawText) else {
			previewGeneration += 1
			isPreviewing = false
			preview = nil
			previewInput = nil
			previewError = "That isn't valid JSON."
			return
		}
		previewGeneration += 1
		let generation = previewGeneration
		isPreviewing = true
		previewError = nil
		preview = nil
		previewInput = nil
		defer {
			if previewGeneration == generation { isPreviewing = false }
		}
		do {
			let response = try await app.client.previewImport(orgId: orgID, definition: parsed)
			guard previewGeneration == generation, importText == rawText else { return }
			preview = response
			previewInput = parsed
			previewedText = rawText
		} catch {
			guard previewGeneration == generation else { return }
			previewError = error.localizedDescription
		}
	}

	@MainActor
	private func applyImport() async {
		guard !isImporting, let input = previewInput, preview != nil else { return }
		isImporting = true
		importError = nil
		defer { isImporting = false }
		do {
			_ = try await app.client.importAgent(orgId: orgID, definition: input)
			importSuccessCount += 1
			await app.loadAgents()
			dismiss()
		} catch {
			importError = error.localizedDescription
		}
	}
}

private enum ImportFileError: LocalizedError, Sendable {
	case invalidUTF8

	var errorDescription: String? {
		switch self {
		case .invalidUTF8:
			"The selected file is not UTF-8 text."
		}
	}
}
