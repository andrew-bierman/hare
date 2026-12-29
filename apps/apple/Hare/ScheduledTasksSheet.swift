import HareKit
import HareUI
import SwiftUI

/// Manages an agent's recurring scheduled tasks: list them, create or edit one, pause or resume one,
/// and delete one. Tasks live on the agent instance and are read over the agent's chat socket.
struct ScheduledTasksSheet: View {
	let agent: Agent
	/// The open chat session, when settings were opened from a chat. Otherwise this sheet opens its own.
	let session: ChatSession?
	let enabled: Bool
	let canEdit: Bool
	let defaultTimezone: String
	let maxPerAgent: Int
	let minIntervalMinutes: Int
	let workflows: [String]

	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var tasks: [ScheduledTask] = []
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var busyTaskID: String?
	@State private var pendingDelete: ScheduledTask?
	@State private var editorTarget: ScheduledTaskEditorTarget?
	@State private var ownedSession: ChatSession?

	private var activeSession: ChatSession? {
		session ?? ownedSession
	}

	var body: some View {
		NavigationStack {
			content
				.navigationTitle("Scheduled Tasks")
				#if os(iOS)
					.navigationBarTitleDisplayMode(.inline)
				#endif
				.toolbar {
					ToolbarItem(placement: .cancellationAction) {
						Button("Done", systemImage: "xmark") { dismiss() }
							.labelStyle(.iconOnly)
							.accessibilityLabel("Done")
					}
					if canEdit && enabled {
						PinnedTrailingToolbarItem {
							Button("Add", systemImage: "plus") {
								editorTarget = ScheduledTaskEditorTarget(task: nil)
							}
							.disabled(activeSession == nil)
						}
						.duoVisibilityPriority(.high)
					}
				}
				.sheet(item: $editorTarget) { target in
					ScheduledTaskEditorSheet(
						session: activeSession,
						task: target.task,
						workflows: workflows,
						defaultTimezone: defaultTimezone,
						maxPerAgent: maxPerAgent,
						minIntervalMinutes: minIntervalMinutes,
						onSaved: { Task { await load() } }
					)
				}
				.confirmationDialog(
					pendingDelete.map { "Delete \($0.name)?" } ?? "Delete Scheduled Task?",
					isPresented: Binding(
						get: { pendingDelete != nil },
						set: { if !$0 { pendingDelete = nil } }
					),
					titleVisibility: .visible
				) {
					if let task = pendingDelete {
						Button("Delete", systemImage: "trash", role: .destructive) {
							pendingDelete = nil
							Task { await delete(task) }
						}
					}
					Button("Cancel", role: .cancel) { pendingDelete = nil }
				} message: {
					Text("It will not run again. This cannot be undone.")
				}
				.alert(
					"Couldn't Update Scheduled Tasks",
					isPresented: Binding(
						get: { actionError != nil },
						set: { if !$0 { actionError = nil } }
					)
				) {
					Button("OK", role: .cancel) {}
				} message: {
					Text(actionError ?? "")
				}
				.task { await prepareSession() }
				.onChange(of: activeSession?.status, initial: true) { _, status in
					guard enabled, status == .connected else { return }
					Task { await load() }
				}
		}
		.modifier(ScheduleToolbarAdaptation(disablesVertical: !(canEdit && enabled)))
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 520)
		#endif
	}

	@ViewBuilder
	private var content: some View {
		if !enabled {
			ContentUnavailableView {
				Label("Scheduled Tasks Off", systemImage: "calendar.badge.clock")
			} description: {
				Text("Turn scheduled tasks on and save to manage them.")
			}
			.frame(maxWidth: .infinity, maxHeight: .infinity)
		} else {
			List {
				if let loadError {
					Section {
						HareInlineErrorView(loadError) {
							Task { await load() }
						}
					}
				}
				Section {
					if tasks.isEmpty {
						if isLoading || (loadError == nil && activeSession?.status != .connected) {
							ForEach(0..<3, id: \.self) { _ in
								HareSkeletonPlaceholder {
									VStack(alignment: .leading, spacing: HareSpacing.xs) {
										Text("Scheduled Task Name")
											.font(HareTypography.body)
										Text("Cron schedule and next run")
											.font(HareTypography.caption)
									}
									.padding(.vertical, HareSpacing.xs)
								}
							}
						}
					} else {
						ForEach(tasks, id: \.id) { task in
							taskRow(task)
						}
					}
				} header: {
					Text("Scheduled Tasks")
				} footer: {
					Text(
						"Recurring prompts that run as metered turns in the agent's timezone. Only the organization owner can add, edit, or remove them."
					)
				}
			}
			.refreshable { await load() }
			.overlay {
				if tasks.isEmpty && !isLoading && loadError == nil && activeSession?.status == .connected {
					ContentUnavailableView {
						Label("No Scheduled Tasks", systemImage: "calendar.badge.clock")
					} description: {
						Text(
							canEdit
								? "Add a recurring prompt to run automatically."
								: "The organization owner can add scheduled tasks."
						)
					} actions: {
						if canEdit {
							Button("Add Schedule", systemImage: "plus") {
								editorTarget = ScheduledTaskEditorTarget(task: nil)
							}
							.disabled(activeSession == nil)
						}
					}
				}
			}
		}
	}

	@ViewBuilder
	private func taskRow(_ task: ScheduledTask) -> some View {
		HStack(alignment: .top, spacing: HareSpacing.md) {
			Group {
				if canEdit {
					Button {
						editorTarget = ScheduledTaskEditorTarget(task: task)
					} label: {
						ScheduledTaskRow(task: task)
					}
					.buttonStyle(.plain)
				} else {
					ScheduledTaskRow(task: task)
				}
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			if canEdit {
				Toggle(
					"Enabled",
					isOn: Binding(
						get: { task.enabled },
						set: { newValue in
							Task { await setEnabled(task, to: newValue) }
						}
					)
				)
				.labelsHidden()
				.disabled(busyTaskID != nil)
				.accessibilityLabel(task.enabled ? "Pause \(task.name)" : "Resume \(task.name)")
				.accessibilityHint(task.enabled ? "Pauses this scheduled task." : "Resumes this scheduled task.")
				.accessibilityIdentifier("schedule.\(task.id).enabled")
			}
		}
		.padding(.vertical, 2)
		.swipeActions(edge: .trailing) {
			if canEdit {
				Button("Delete", systemImage: "trash", role: .destructive) {
					pendingDelete = task
				}
				.disabled(busyTaskID != nil)
			}
		}
		.contextMenu {
			if canEdit {
				Button("Edit", systemImage: "pencil") {
					editorTarget = ScheduledTaskEditorTarget(task: task)
				}
				Button("Delete", systemImage: "trash", role: .destructive) {
					pendingDelete = task
				}
				.disabled(busyTaskID != nil)
			}
		}
	}

	@MainActor
	private func prepareSession() async {
		guard enabled else { return }
		if let session {
			if session.status == .connected {
				await load()
			}
			return
		}
		guard ownedSession == nil else { return }
		guard let created = app.chatSession(for: agent) else {
			loadError = "No organization is selected."
			return
		}
		ownedSession = created
		await created.run()
	}

	@MainActor
	private func load() async {
		guard !isLoading, let session = activeSession, session.status == .connected else { return }
		isLoading = true
		defer { isLoading = false }
		do {
			tasks = try await session.listScheduledTasks()
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func replace(_ task: ScheduledTask) {
		if let index = tasks.firstIndex(where: { $0.id == task.id }) {
			tasks[index] = task
		} else {
			tasks.append(task)
		}
	}

	/// Pauses or resumes a task, showing the new state at once and reverting if the agent refuses.
	@MainActor
	private func setEnabled(_ task: ScheduledTask, to enabled: Bool) async {
		guard canEdit, busyTaskID == nil, let session = activeSession else { return }
		busyTaskID = task.id
		defer { busyTaskID = nil }
		actionError = nil
		replace(task.settingEnabled(enabled))
		do {
			let updated = try await session.updateScheduledTask(
				UpdateScheduledTaskInput(id: task.id, enabled: enabled)
			)
			replace(updated)
		} catch {
			replace(task)
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func delete(_ task: ScheduledTask) async {
		guard canEdit, busyTaskID == nil, let session = activeSession else { return }
		busyTaskID = task.id
		defer { busyTaskID = nil }
		actionError = nil
		do {
			_ = try await session.deleteScheduledTask(id: task.id)
			tasks.removeAll { $0.id == task.id }
		} catch {
			actionError = error.localizedDescription
		}
	}
}

/// Applies `.duoDisablesVerticalToolbar()` only when the sheet has a single toolbar button.
private struct ScheduleToolbarAdaptation: ViewModifier {
	let disablesVertical: Bool

	func body(content: Content) -> some View {
		if disablesVertical {
			content.duoDisablesVerticalToolbar()
		} else {
			content
		}
	}
}

private struct ScheduledTaskEditorTarget: Identifiable {
	let id: String
	let task: ScheduledTask?

	init(task: ScheduledTask?) {
		self.task = task
		id = task.map { "edit-\($0.id)" } ?? "new"
	}
}

private struct ScheduledTaskRow: View {
	let task: ScheduledTask

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(alignment: .firstTextBaseline, spacing: HareSpacing.sm) {
				Text(task.name)
					.font(HareTypography.headline)
				Spacer(minLength: HareSpacing.sm)
				Text(statusText)
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			}
			Text(detailText)
				.font(HareTypography.subheadline)
				.foregroundStyle(.secondary)
				.lineLimit(2)
			if let lastError = task.lastError, !lastError.isEmpty {
				HareInlineErrorView("Last run failed: \(lastError)")
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.contentShape(Rectangle())
	}

	private var statusText: String {
		guard task.enabled else { return "Off" }
		let next = task.nextRunDate?.formatted(date: .abbreviated, time: .shortened) ?? "—"
		return "On · next: \(next)"
	}

	private var detailText: String {
		var parts = [task.schedule]
		if let timezone = task.timezone, !timezone.isEmpty {
			parts.append(timezone)
		}
		if let workflow = task.workflow, !workflow.isEmpty {
			parts.append("workflow: \(workflow)")
		}
		return parts.joined(separator: " · ")
	}
}

/// Creates a scheduled task or edits an existing one. The workflow choice only sends `workflow` when
/// it differs from the saved task, and sends an explicit null to return to a chat turn.
private struct ScheduledTaskEditorSheet: View {
	let session: ChatSession?
	let existing: ScheduledTask?
	let workflows: [String]
	let defaultTimezone: String
	let maxPerAgent: Int
	let minIntervalMinutes: Int
	let onSaved: () -> Void

	@Environment(\.dismiss) private var dismiss
	@State private var name: String
	@State private var prompt: String
	@State private var schedule: String
	@State private var timezone: String
	@State private var workflow: ScheduledTaskRunTarget
	@State private var isSaving = false
	@State private var saveError: String?
	@State private var showsSaveError = false

	init(
		session: ChatSession?,
		task: ScheduledTask?,
		workflows: [String],
		defaultTimezone: String,
		maxPerAgent: Int,
		minIntervalMinutes: Int,
		onSaved: @escaping () -> Void
	) {
		self.session = session
		existing = task
		self.workflows = workflows
		self.defaultTimezone = defaultTimezone
		self.maxPerAgent = maxPerAgent
		self.minIntervalMinutes = minIntervalMinutes
		self.onSaved = onSaved
		_name = State(initialValue: task?.name ?? "")
		_prompt = State(initialValue: task?.prompt ?? "")
		_schedule = State(initialValue: task?.schedule ?? "")
		_timezone = State(initialValue: task?.timezone ?? defaultTimezone)
		_workflow = State(initialValue: task?.runTarget ?? .chat)
	}

	private var trimmedName: String {
		name.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedPrompt: String {
		prompt.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedSchedule: String {
		schedule.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedTimezone: String {
		timezone.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var nameTooLong: Bool { trimmedName.count > 80 }
	private var promptTooLong: Bool { trimmedPrompt.count > 2000 }

	private var canSave: Bool {
		!isSaving
			&& !trimmedName.isEmpty && !nameTooLong
			&& !trimmedPrompt.isEmpty && !promptTooLong
			&& !trimmedSchedule.isEmpty
	}

	private var promptTitle: String {
		workflow == .chat ? "Prompt" : "Workflow input"
	}

	private var promptPlaceholder: String {
		workflow == .chat
			? "What should the agent do when this fires?"
			: "What should the workflow start with?"
	}

	/// The agent's saved workflows, plus a task's saved workflow if the agent no longer has it.
	private var workflowChoices: [String] {
		var choices = workflows
		if case .workflow(let saved) = workflow, !choices.contains(saved) {
			choices.append(saved)
		}
		return choices
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					TextField("Name", text: $name, prompt: Text("Morning brief"))
						.disabled(isSaving)
						.accessibilityIdentifier("scheduleName")
				} header: {
					Text("Name")
				} footer: {
					if nameTooLong {
						Text("Use at most 80 characters.")
							.foregroundStyle(.red)
					}
				}
				Section {
					if !workflowChoices.isEmpty {
						Picker("Runs", selection: $workflow) {
							Text("Chat reply").tag(ScheduledTaskRunTarget.chat)
							ForEach(workflowChoices, id: \.self) { workflowName in
								Text(workflowName).tag(ScheduledTaskRunTarget.workflow(workflowName))
							}
						}
						.disabled(isSaving)
						.accessibilityIdentifier("scheduleWorkflow")
					}
					TextField(
						promptTitle,
						text: $prompt,
						prompt: Text(promptPlaceholder),
						axis: .vertical
					)
					.lineLimit(3...8)
					.disabled(isSaving)
					.accessibilityIdentifier("schedulePrompt")
				} header: {
					Text("Run")
				} footer: {
					if promptTooLong {
						Text("Use at most 2000 characters.")
							.foregroundStyle(.red)
					}
				}
				Section {
					TextField("Schedule", text: $schedule, prompt: Text("every day at 09:00"))
						.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
						#endif
						.disabled(isSaving)
						.accessibilityIdentifier("scheduleExpression")
				} header: {
					Text("Schedule")
				} footer: {
					Text(
						"Supports \"every 15 minutes\", \"every 2 hours\", \"every day at 09:00\", \"every weekday at 09:00\", or \"every week on mon,thu at 18:30\". Minimum interval: \(minIntervalMinutes) minutes. At most \(maxPerAgent) schedules per agent."
					)
				}
				Section {
					TextField("Timezone", text: $timezone, prompt: Text(defaultTimezone))
						.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
						#endif
						.disabled(isSaving)
						.accessibilityIdentifier("scheduleTimezone")
				} header: {
					Text("Timezone")
				} footer: {
					Text("Leave blank to use the agent's timezone (\(defaultTimezone)).")
				}
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle(existing == nil ? "New Schedule" : "Edit Schedule")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Cancel", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Cancel")
						.disabled(isSaving)
				}
				ToolbarItem(placement: .confirmationAction) {
					Button("Save") { Task { await save() } }
						.disabled(!canSave)
				}
			}
			.interactiveDismissDisabled(isSaving)
			.alert("Couldn't Save Schedule", isPresented: $showsSaveError) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(saveError ?? "")
			}
		}
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 460)
		#endif
	}

	@MainActor
	private func save() async {
		guard canSave else { return }
		guard let session else {
			saveError = "Not connected to the agent."
			showsSaveError = true
			return
		}
		isSaving = true
		defer { isSaving = false }
		let timezoneInput = trimmedTimezone.isEmpty ? nil : trimmedTimezone
		do {
			if let existing {
				let change = UpdateScheduledTaskInput.workflowChange(
					chosen: workflow,
					saved: existing.workflow
				)
				let input = UpdateScheduledTaskInput(
					id: existing.id,
					name: trimmedName,
					prompt: trimmedPrompt,
					schedule: trimmedSchedule,
					timezone: timezoneInput,
					workflow: change
				)
				_ = try await session.updateScheduledTask(input)
			} else {
				let input = CreateScheduledTaskInput(
					name: trimmedName,
					prompt: trimmedPrompt,
					schedule: trimmedSchedule,
					timezone: timezoneInput,
					workflow: workflow.workflowName
				)
				_ = try await session.createScheduledTask(input)
			}
			onSaved()
			dismiss()
		} catch {
			saveError = error.localizedDescription
			showsSaveError = true
		}
	}
}
