import HareKit
import HareUI
import SwiftUI

/// Manages an agent's recurring scheduled tasks: list them, create or edit one, pause or resume one,
/// and delete one. Tasks live on the agent instance and are read over the agent's chat socket.
struct ScheduledTasksSheet: View {
	private enum TaskStatusFilter: String, CaseIterable, Identifiable {
		case all = "All"
		case enabled = "On"
		case paused = "Off"
		var id: String { rawValue }
	}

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
	@State private var searchQuery = ""
	@State private var statusFilter: TaskStatusFilter = .all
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

	private var filteredTasks: [ScheduledTask] {
		let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
		return tasks.filter { task in
			switch statusFilter {
			case .all:
				break
			case .enabled:
				guard task.enabled else { return false }
			case .paused:
				guard !task.enabled else { return false }
			}
			guard !query.isEmpty else { return true }
			return task.name.localizedStandardContains(query)
				|| task.prompt.localizedStandardContains(query)
				|| task.schedule.localizedStandardContains(query)
				|| (task.timezone?.localizedStandardContains(query) ?? false)
				|| (task.workflow?.localizedStandardContains(query) ?? false)
				|| (task.lastError?.localizedStandardContains(query) ?? false)
		}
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
						HareDismissButton { dismiss() }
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
				.hareSensoryFeedback(.selection, trigger: statusFilter)
				.sensoryFeedback(.error, trigger: actionError) { _, error in
					error != nil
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
					if !tasks.isEmpty {
						Picker("Status", selection: $statusFilter) {
							ForEach(TaskStatusFilter.allCases) { filter in
								Text(filter.rawValue).tag(filter)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityLabel("Filter scheduled tasks by status")
					}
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
					} else if filteredTasks.isEmpty {
						VStack(alignment: .leading, spacing: HareSpacing.sm) {
							Text("No scheduled tasks match the current filter.")
								.font(HareTypography.callout)
								.foregroundStyle(.secondary)
							Button("Clear Filters") {
								searchQuery = ""
								statusFilter = .all
							}
							.buttonStyle(.borderless)
						}
						.padding(.vertical, HareSpacing.xs)
					} else {
						ForEach(filteredTasks, id: \.id) { task in
							taskRow(task)
						}
					}
				} header: {
					Text("Scheduled Tasks")
				} footer: {
					Text(
						"Recurring prompts that run as metered turns in the agent's time zone (\(defaultTimezone)). Only the organization owner can add, edit, or remove them."
					)
				}
			}
			.searchable(text: $searchQuery, prompt: "Search scheduled tasks")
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
							.equatable()
					}
					.buttonStyle(.plain)
				} else {
					ScheduledTaskRow(task: task)
						.equatable()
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
		.padding(.vertical, HareSpacing.xxs)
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

private struct ScheduledTaskRow: View, Equatable {
	let task: ScheduledTask

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.task == rhs.task
	}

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
