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
	@State private var actionSuccessCount = 0

	private var activeSession: ChatSession? {
		session ?? ownedSession
	}

	private var isAtCapacity: Bool {
		maxPerAgent > 0 && tasks.count >= maxPerAgent
	}

	private var healthSummary: ScheduleHealthSummary {
		ScheduleHealthSummary(tasks: tasks, maxPerAgent: maxPerAgent)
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
							.disabled(activeSession == nil || isAtCapacity)
							.accessibilityHint(
								isAtCapacity
									? "Maximum of \(maxPerAgent) scheduled tasks reached"
									: "Creates a new scheduled task"
							)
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
				.hareSensoryFeedback(.success, trigger: actionSuccessCount)
				.hareSensoryFeedback(.error, trigger: actionError) { _, error in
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
				if !tasks.isEmpty {
					Section {
						ScheduleHealthHeaderCard(summary: healthSummary)
							.equatable()
							.listRowInsets(EdgeInsets(top: HareSpacing.xs, leading: 0, bottom: HareSpacing.xs, trailing: 0))
							.listRowBackground(Color.clear)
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
						"Recurring prompts that run as metered turns in the agent's timezone. Only the organization owner can add, edit, or remove them."
					)
				}
			}
			.searchable(text: $searchQuery, prompt: "Search scheduled tasks")
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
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
				Button("Duplicate", systemImage: "doc.on.doc") {
					Task { await duplicate(task) }
				}
				.disabled(busyTaskID != nil || isAtCapacity)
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
			actionSuccessCount += 1
		} catch {
			replace(task)
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func duplicate(_ task: ScheduledTask) async {
		guard canEdit, !isAtCapacity, busyTaskID == nil, let session = activeSession else { return }
		busyTaskID = task.id
		defer { busyTaskID = nil }
		actionError = nil
		let suffix = " Copy"
		let trimmedName = task.name.trimmingCharacters(in: .whitespacesAndNewlines)
		let maxBase = 80 - suffix.count
		let base = trimmedName.count > maxBase ? String(trimmedName.prefix(maxBase)) : trimmedName
		let copyName = (base.isEmpty ? "Schedule" : base) + suffix
		do {
			let created = try await session.createScheduledTask(
				CreateScheduledTaskInput(
					name: copyName,
					prompt: task.prompt,
					schedule: task.schedule,
					timezone: task.timezone,
					workflow: task.workflow
				)
			)
			replace(created)
			actionSuccessCount += 1
		} catch {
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
			actionSuccessCount += 1
		} catch {
			actionError = error.localizedDescription
		}
	}
}

private struct ScheduleHealthSummary: Equatable {
	let total: Int
	let maxPerAgent: Int
	let active: Int
	let paused: Int
	let failing: Int

	init(tasks: [ScheduledTask], maxPerAgent: Int) {
		self.total = tasks.count
		self.maxPerAgent = maxPerAgent
		var activeCount = 0
		var pausedCount = 0
		var failingCount = 0
		for task in tasks {
			if task.enabled {
				activeCount += 1
			} else {
				pausedCount += 1
			}
			if let error = task.lastError, !error.isEmpty {
				failingCount += 1
			}
		}
		self.active = activeCount
		self.paused = pausedCount
		self.failing = failingCount
	}

	var isAtCapacity: Bool {
		maxPerAgent > 0 && total >= maxPerAgent
	}
}

private struct ScheduleHealthHeaderCard: View, Equatable {
	let summary: ScheduleHealthSummary

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.summary == rhs.summary
	}

	private var statusSymbol: String {
		if summary.failing > 0 { return "exclamationmark.triangle.fill" }
		if summary.isAtCapacity { return "gauge.with.dots.needle.100percent" }
		return "calendar.badge.clock"
	}

	private var statusTint: Color {
		if summary.failing > 0 { return HareColors.error }
		if summary.isAtCapacity { return HareColors.warning }
		return HareColors.accent
	}

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			Image(systemName: statusSymbol)
				.foregroundStyle(statusTint)
				.accessibilityHidden(true)
			Text(
				summary.maxPerAgent > 0
					? "\(summary.total) of \(summary.maxPerAgent) schedules"
					: "\(summary.total) schedules"
			)
			.font(HareTypography.subheadline.weight(.medium))
			.monospacedDigit()
			Spacer(minLength: HareSpacing.xs)
			if summary.active > 0 {
				HareBadge("\(summary.active) on", tone: .success)
			}
			if summary.paused > 0 {
				HareBadge("\(summary.paused) off", tone: .neutral)
			}
			if summary.failing > 0 {
				HareBadge("\(summary.failing) failing", tone: .error)
			} else if summary.isAtCapacity {
				HareBadge("At limit", tone: .warning)
			}
		}
		.padding(.horizontal, HareSpacing.md)
		.padding(.vertical, HareSpacing.sm)
		.hareGlassSurface(style: .regular, cornerRadius: HareRadius.md)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(
					summary.failing > 0
						? HareColors.error.opacity(0.35)
						: HareColors.separator.opacity(0.3)
				)
		)
		.accessibilityElement(children: .combine)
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
