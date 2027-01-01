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
	@State private var confirmsDelete = false
	@State private var isDeleting = false
	@State private var isArchiving = false
	@State private var deleteError: String?
	@State private var pauseError: String?
	@State private var saveSuccessCount = 0
	@State private var pauseFeedbackCount = 0

	private var canManage: Bool { app.canManageAgents }

	var body: some View {
		NavigationStack {
			Group {
				if let model, let render = model.renderModel {
					SettingsSpecForm(model: render) {
						if canManage { removalSection }
					}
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
			#if os(iOS)
				// The readable measure leaves margins on iPad, which take the form's own background.
				.background(Color(uiColor: .systemGroupedBackground))
				// On a Mac this is an inspector: a title here would rename the window around it.
				.navigationTitle("\(agent.name) Settings")
			#endif
			.toolbar {
				if !isMacInspector {
					ToolbarItemGroup(placement: .cancellationAction) {
						doneButton
						if isPaused { PausedBadge() }
						if model?.isDirty == true, model?.isSaving != true {
							HareBadge("Unsaved", tone: .warning)
								.accessibilityLabel("Unsaved changes")
						}
					}
					ToolbarItem(placement: .primaryAction) { moreMenu }
					if let model, model.canEdit {
						ToolbarItemGroup(placement: .confirmationAction) {
							if model.isSaving {
								ProgressView()
									.controlSize(.small)
									.accessibilityLabel("Saving settings")
							}
							saveButton(model)
						}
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
						if model?.isDirty == true, model?.isSaving != true {
							HareBadge("Unsaved", tone: .warning)
								.accessibilityLabel("Unsaved changes")
						}
						Spacer()
						moreMenu.fixedSize()
						if let model, model.canEdit {
							if model.isSaving {
								ProgressView()
									.controlSize(.small)
									.accessibilityLabel("Saving settings")
							}
							saveButton(model).labelStyle(.titleOnly)
						}
					}
					.padding(HareSpacing.md)
					.background(.bar)
				}
			}
			.interactiveDismissDisabled(model?.isDirty == true)
			.applying(presentations)
		}
		.task(id: agent.id) {
			isPaused = agent.status == .suspended
			let model = app.agentSettings(for: agent)
			self.model = model
			noOrg = model == nil
			await model?.load()
		}
		.hareSensoryFeedback(.success, trigger: saveSuccessCount)
		.hareSensoryFeedback(.success, trigger: pauseFeedbackCount)
		.hareSensoryFeedback(.error, trigger: showsSaveError)
	}

	/// The alerts and sheets, apart from `body` so the type checker can solve each in time.
	private func presentations(_ content: some View) -> some View {
		content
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
		.alert("Delete \(agent.name)?", isPresented: $confirmsDelete) {
			Button("Delete Agent", role: .destructive) { Task { await deleteAgent() } }
			Button("Cancel", role: .cancel) {}
		} message: {
			Text("This removes the agent, its settings, chats, files, schedules, webhooks and workflows. Usage and billing history stay. This cannot be undone. To keep them, archive the agent instead.")
		}
		.alert(
			"Couldn't Delete Agent",
			isPresented: Binding(
				get: { deleteError != nil },
				set: { if !$0 { deleteError = nil } }
			)
		) {
			Button("OK", role: .cancel) {}
		} message: {
			Text(deleteError ?? "")
		}
		.sheet(isPresented: $showsConnectedApps) {
			if let session { ConnectedAppsView(session: session) }
		}
		.sheet(isPresented: $showsMemory) {
			MemorySheet(
				session: session,
				enabled: model?.draft["memory"]?["enabled"]?.bool ?? true,
				maxTokens: model?.draft["memory"]?["maxTokens"]?.number.map { Int($0) }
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
				Button("Archive agent", systemImage: "archivebox") {
					Task { await archive() }
				}
				.disabled(isArchiving)
				Button("Delete agent", systemImage: "trash", role: .destructive) {
					confirmsDelete = true
				}
				.disabled(isDeleting)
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

	/// The bottom of every page of the settings: put the agent away, or remove it.
	private var removalSection: some View {
		Section {
			Button("Archive agent", systemImage: "archivebox") {
				Task { await archive() }
			}
			.disabled(isArchiving)
			.accessibilityIdentifier("settingsArchiveAgent")
			Button(role: .destructive) {
				confirmsDelete = true
			} label: {
				// A form tints the icon with the accent colour; it should be as red as the words.
				Label("Delete agent", systemImage: "trash")
					.foregroundStyle(.red)
			}
			.disabled(isDeleting)
			.accessibilityIdentifier("settingsDeleteAgent")
		} header: {
			Text("Archive or Delete")
		} footer: {
			Text(
				"Archiving hides the agent and stops its schedules and triggers. Chats, files and settings are kept, and you can restore it. Deleting cannot be undone."
			)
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
			pauseFeedbackCount += 1
			await app.loadAgents()
		} catch {
			pauseError = error.localizedDescription
		}
	}

	@MainActor
	private func archive() async {
		guard !isArchiving, let orgID = app.selectedOrgID else { return }
		isArchiving = true
		defer { isArchiving = false }
		do {
			_ = try await app.client.setAgentArchived(orgId: orgID, agentId: agent.id, archived: true)
			await app.loadAgents()
			finish()
		} catch {
			pauseError = error.localizedDescription
		}
	}

	@MainActor
	private func deleteAgent() async {
		guard !isDeleting, let orgID = app.selectedOrgID else { return }
		isDeleting = true
		defer { isDeleting = false }
		do {
			_ = try await app.client.deleteAgent(orgId: orgID, agentId: agent.id)
			await app.loadAgents()
			finish()
		} catch {
			deleteError = error.localizedDescription
		}
	}

	/// Saves, then rereads the connected apps: the new version may add or remove some.
	private func save(_ model: SpecSettingsModel) async {
		await model.save()
		await app.loadPersona(for: agent.id, refresh: true)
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
	let maxTokens: Int?
	@Environment(\.dismiss) private var dismiss

	var body: some View {
		NavigationStack {
			AgentMemoryEditorForm(session: session, enabled: enabled, maxTokens: maxTokens, showsToolbarSave: true)
				.navigationTitle("Your Memory")
				.toolbar {
					ToolbarItem(placement: .cancellationAction) {
						HareDismissButton { dismiss() }
					}
				}
		}
	}
}

extension View {
	fileprivate func applying(_ transform: (Self) -> some View) -> some View {
		transform(self)
	}
}
