import HareKit
import HareSettingsKit
import HareUI
import SwiftUI

/// An agent's settings, rendered from the json-render spec hare-web serves (J1) with stock SwiftUI controls,
/// so the layout changes server-side. Owners and admins save a new version; members see it read-only but can
/// still edit their own memory.
struct AgentSettingsView: View {
	let agent: Agent
	/// The open chat, for the member's memory callables.
	let session: ChatSession?
	/// Closes the inspector; a sheet dismisses itself.
	var close: (() -> Void)?
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var model: SpecSettingsModel?
	@State private var noOrg = false
	@State private var showsMemory = false
	@State private var showsConnectedApps = false
	@State private var showsMcpCatalog = false
	@State private var showsMcpSecrets = false
	@State private var showsSkills = false
	@State private var showsWorkflows = false
	@State private var showsWebhook = false
	@State private var showsScheduledTasks = false
	@State private var showsExportImport = false
	@State private var confirmsDiscard = false
	@State private var showsSaveError = false
	@State private var isPaused = false
	@State private var isPausing = false
	@State private var pauseError: String?
	@State private var saveSuccessCount = 0

	private var canManage: Bool { app.canManageAgents }

	var body: some View {
		NavigationStack {
			Group {
				if let model, let render = model.renderModel {
					SettingsSpecForm(model: render)
						.disabled(model.isSaving)
						// Wide sheets and inspectors keep a readable form measure; compact sheets are unchanged.
						.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
						.frame(maxWidth: .infinity)
				} else if let error = model?.loadError ?? (noOrg ? "No organization is selected." : nil) {
					ContentUnavailableView {
						Label("Couldn't Load Settings", systemImage: "exclamationmark.triangle")
					} description: {
						Text(error)
					} actions: {
						if let model {
							Button("Try Again") { Task { await model.load() } }
						}
					}
				} else {
					Form {
						Section {
							ForEach(0..<4, id: \.self) { _ in
								HareSkeletonPlaceholder {
									VStack(alignment: .leading, spacing: HareSpacing.xs) {
										Text("Setting Title")
											.font(HareTypography.body)
										Text("Secondary setting description")
											.font(HareTypography.caption)
									}
								}
							}
						}
					}
					.formStyle(.grouped)
					.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
					.frame(maxWidth: .infinity)
					.accessibilityLabel("Loading agent settings")
				}
			}
			.navigationTitle("\(agent.name) Settings")
			.toolbar {
				if !isMacInspector {
					ToolbarItemGroup(placement: .cancellationAction) {
						doneButton
						if isPaused { PausedBadge() }
					}
					ToolbarItem(placement: .primaryAction) { moreMenu }
					if let model, model.canEdit {
						ToolbarItem(placement: .confirmationAction) { saveButton(model) }
					}
				}
			}
			// The window toolbar is above the inspector's divider, which takes the clicks of a button it
			// crosses, so a Mac inspector keeps its buttons at its own foot.
			.safeAreaInset(edge: .bottom, spacing: 0) {
				if isMacInspector {
					HStack {
						doneButton.labelStyle(.titleOnly)
						if isPaused { PausedBadge() }
						Spacer()
						moreMenu.fixedSize()
						if let model, model.canEdit { saveButton(model).labelStyle(.titleOnly) }
					}
					.padding(HareSpacing.md)
					.background(.bar)
				}
			}
			.interactiveDismissDisabled(model?.isDirty == true)
			.alert("Discard Changes?", isPresented: $confirmsDiscard) {
				Button("Discard Changes", role: .destructive) { finish() }
				Button("Keep Editing", role: .cancel) {}
			} message: {
				Text("Your changes to this agent's settings haven't been saved.")
			}
			.alert("Couldn't Save Settings", isPresented: $showsSaveError) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(model?.saveError ?? "")
			}
			.alert(
				"Couldn't Update Agent",
				isPresented: Binding(
					get: { pauseError != nil },
					set: { if !$0 { pauseError = nil } }
				)
			) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(pauseError ?? "")
			}
			.sheet(isPresented: $showsConnectedApps) {
				if let session { ConnectedAppsView(session: session) }
			}
			.sheet(isPresented: $showsMemory) {
				MemorySheet(
					session: session,
					enabled: model?.draft["memory"]?["enabled"]?.bool ?? true
				)
			}
			.sheet(isPresented: $showsMcpCatalog) {
				if let model {
					McpCatalogSheet(client: app.client, model: model)
				}
			}
			.sheet(isPresented: $showsMcpSecrets) {
				if let model, let orgID = app.selectedOrgID {
					McpSecretsSheet(
						orgID: orgID,
						agentID: agent.id,
						serverNames: model.savedMcpServerNames,
						canEdit: model.canEdit
					)
				}
			}
			.sheet(isPresented: $showsSkills) {
				if let orgID = app.selectedOrgID {
					SkillsSheet(orgID: orgID, agent: agent, canEdit: canManage)
				}
			}
			.sheet(isPresented: $showsWorkflows) {
				if let orgID = app.selectedOrgID {
					WorkflowsSheet(
						orgID: orgID,
						agent: agent,
						initialWorkflows: AgentWorkflowOption.extract(from: model?.draft ?? [:])
					)
				}
			}
			.sheet(isPresented: $showsWebhook) {
				if let orgID = app.selectedOrgID {
					AgentWebhookSheet(
						orgID: orgID,
						agent: agent,
						canEdit: canManage,
						workflow: webhookWorkflow
					)
				}
			}
			.sheet(isPresented: $showsExportImport) {
				if let orgID = app.selectedOrgID {
					AgentExportImportSheet(orgID: orgID, agent: agent)
				}
			}
			.sheet(isPresented: $showsScheduledTasks) {
				if let model {
					ScheduledTasksSheet(
						agent: agent,
						session: session,
						enabled: model.draft["schedules"]?["enabled"]?.bool ?? true,
						canEdit: app.selectedOrg?.role == .owner,
						defaultTimezone: model.draft["timezone"]?.string ?? agent.timezone,
						maxPerAgent: model.draft["schedules"]?["maxPerAgent"]?.number.map { Int($0) }
							?? 10,
						minIntervalMinutes: model.draft["schedules"]?["minIntervalMinutes"]?.number
							.map { Int($0) } ?? 5,
						workflows: model.draft["workflows"]?.array?.compactMap { $0["name"]?.string } ?? []
					)
				}
			}
		}
		.task(id: agent.id) {
			isPaused = agent.status == .suspended
			let model = app.agentSettings(for: agent)
			self.model = model
			noOrg = model == nil
			await model?.load()
		}
		.hareSensoryFeedback(.success, trigger: saveSuccessCount)
		.hareSensoryFeedback(.error, trigger: showsSaveError)
	}

	private var webhookWorkflow: String? {
		model?.draft["workflows"]?.array?
			.first(where: { $0["triggers"]?["webhook"]?.bool == true })?["name"]?.string
	}

	private var isMacInspector: Bool {
		#if os(macOS)
			close != nil
		#else
			false
		#endif
	}

	private var doneButton: some View {
		Button("Done", systemImage: "xmark") {
			if model?.isDirty == true { confirmsDiscard = true } else { finish() }
		}
		.labelStyle(.iconOnly)
		.accessibilityLabel("Done")
		.disabled(model?.isSaving == true)
	}

	private var moreMenu: some View {
		Menu("More", systemImage: "ellipsis.circle") {
			Button("Workflows", systemImage: "point.3.connected.trianglepath.dotted") { showsWorkflows = true }
			Button("Skills", systemImage: "sparkles") { showsSkills = true }
			Button("Webhooks", systemImage: "bolt.horizontal") { showsWebhook = true }
			if model != nil {
				Button("Scheduled Tasks", systemImage: "calendar.badge.clock") { showsScheduledTasks = true }
			}
			Button("Export / Import", systemImage: "arrow.up.arrow.down") {
				showsExportImport = true
			}
			Button("Your Memory", systemImage: "brain") { showsMemory = true }
			if model != nil {
				Button("MCP Header Secrets", systemImage: "key.fill") { showsMcpSecrets = true }
			}
			if session?.mcpServers.isEmpty == false {
				Button("MCP Apps", systemImage: "powerplug") { showsConnectedApps = true }
			}
			if canManage {
				Button {
					Task { await togglePaused() }
				} label: {
					Label(
						isPaused ? "Resume agent" : "Pause agent",
						systemImage: isPaused ? "play.circle" : "pause.circle"
					)
				}
				.disabled(isPausing)
			}
			if let model, model.canEdit {
				Button("Browse MCP Catalog", systemImage: "books.vertical") {
					showsMcpCatalog = true
				}
				Button("Discard Changes", systemImage: "arrow.uturn.backward", role: .destructive) {
					model.discard()
				}
				.disabled(!model.isDirty || model.isSaving)
			}
		}
	}

	private func saveButton(_ model: SpecSettingsModel) -> some View {
		Button("Save") { Task { await save(model) } }
			.disabled(!model.canSave)
			.keyboardShortcut("s")
	}

	private func finish() {
		if let close { close() } else { dismiss() }
	}

	@MainActor
	private func togglePaused() async {
		guard !isPausing, let orgID = app.selectedOrgID else { return }
		let paused = !isPaused
		isPausing = true
		defer { isPausing = false }
		do {
			_ = try await app.client.setAgentPaused(
				orgId: orgID, agentId: agent.id, paused: paused)
			isPaused = paused
			await app.loadAgents()
		} catch {
			pauseError = error.localizedDescription
		}
	}

	/// Saves, then rereads the connected apps: the new version may add or remove some.
	private func save(_ model: SpecSettingsModel) async {
		await model.save()
		if model.saveError == nil {
			saveSuccessCount += 1
			await session?.refreshMcpServers()
		} else {
			showsSaveError = true
		}
	}
}

/// The member's own memory with this agent, through the agent's `getMemory`/`setMemory` callables.
private struct MemorySheet: View {
	let session: ChatSession?
	let enabled: Bool
	@Environment(\.dismiss) private var dismiss
	@State private var text: String?
	@State private var draft = ""
	@State private var error: String?
	@State private var isSaving = false
	@State private var saveCount = 0

	private var canSave: Bool {
		enabled && text != nil && draft != text && !isSaving
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					if !enabled {
						Text("Memory is off for this agent.").foregroundStyle(.secondary)
					} else if session == nil {
						Text("Open a chat with this agent to see your memory.").foregroundStyle(.secondary)
					} else if text != nil {
						TextField("Memory", text: $draft, prompt: Text("Nothing yet."), axis: .vertical)
							.lineLimit(6...20)
							.disabled(isSaving)
							.accessibilityIdentifier("memoryEditor")
					} else if error == nil {
						ProgressView()
							.frame(maxWidth: .infinity, alignment: .center)
					}
					if let error {
						HareInlineErrorView(error)
					}
				} header: {
					Text("Memory")
				} footer: {
					Text("What this agent keeps about you across conversations. Only you see it. Edits reach the agent with your next message.")
				}
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("Your Memory")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Done")
				}
				if enabled, session != nil {
					ToolbarItem(placement: .confirmationAction) {
						Button("Save") { Task { await save() } }
							.disabled(!canSave)
							.keyboardShortcut("s")
					}
				}
			}
			.task(id: enabled) {
				guard enabled, text == nil, let session else { return }
				do {
					let memory = try await session.call("getMemory").string ?? ""
					text = memory
					draft = memory
				} catch {
					self.error = error.localizedDescription
				}
			}
			.hareSensoryFeedback(.success, trigger: saveCount)
		}
	}

	private func save() async {
		isSaving = true
		defer { isSaving = false }
		do {
			let saved = try await session?.call("setMemory", [.string(draft)])
			let updated = saved?.string ?? draft
			text = updated
			draft = updated
			error = nil
			saveCount += 1
		} catch {
			self.error = error.localizedDescription
		}
	}
}

/// Browses free remote MCP servers from the Official MCP Registry and curated defaults.
private struct McpCatalogSheet: View {
	let client: any HareClient
	let model: SpecSettingsModel
	@Environment(\.dismiss) private var dismiss
	@State private var query = ""
	@State private var entries: [McpCatalogEntry] = []
	@State private var degraded = false
	@State private var isLoading = false
	@State private var error: String?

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
				} else {
					Section {
						ForEach(entries) { entry in
							let added = model.configuredMcpUrls.contains(entry.url)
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
								Button(added ? "Added" : "Add") {
									model.addMcpServer(entry)
								}
								.buttonStyle(.bordered)
								.disabled(added || model.configuredMcpUrls.count >= 10)
							}
							.padding(.vertical, HareSpacing.xs)
						}
					}
				}
			}
			.searchable(text: $query, prompt: "Search MCP servers")
			.navigationTitle("MCP Catalog")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Done")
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
