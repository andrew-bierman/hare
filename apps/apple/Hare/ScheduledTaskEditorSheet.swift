import HareKit
import HareUI
import SwiftUI

/// Creates a scheduled task or edits an existing one. The workflow choice only sends `workflow` when
/// it differs from the saved task, and sends an explicit null to return to a chat turn.
struct ScheduledTaskEditorSheet: View {
	private struct SchedulePreset: Identifiable {
		let label: String
		let expression: String
		let intervalMinutes: Int?
		var id: String { expression }
	}

	private static let allPresets: [SchedulePreset] = [
		SchedulePreset(label: "Every 30m", expression: "every 30 minutes", intervalMinutes: 30),
		SchedulePreset(label: "Hourly", expression: "every 1 hour", intervalMinutes: 60),
		SchedulePreset(label: "Daily 9 AM", expression: "every day at 09:00", intervalMinutes: nil),
		SchedulePreset(label: "Weekdays 9 AM", expression: "every weekday at 09:00", intervalMinutes: nil),
		SchedulePreset(label: "Weekly Mon", expression: "every week on mon at 09:00", intervalMinutes: nil),
	]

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
	@State private var presetSelectionCount = 0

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

	private var availablePresets: [SchedulePreset] {
		Self.allPresets.filter { preset in
			guard let minutes = preset.intervalMinutes else { return true }
			return minutes >= minIntervalMinutes
		}
	}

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
						Text("Use at most 80 characters (\(trimmedName.count) / 80).")
							.foregroundStyle(HareColors.error)
							.monospacedDigit()
					} else if trimmedName.count >= 60 {
						Text("\(trimmedName.count) / 80 characters")
							.monospacedDigit()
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
						Text("Use at most 2,000 characters (\(trimmedPrompt.count.formatted()) / 2,000).")
							.foregroundStyle(HareColors.error)
							.monospacedDigit()
					} else if !trimmedPrompt.isEmpty {
						Text("\(trimmedPrompt.count.formatted()) / 2,000 characters")
							.monospacedDigit()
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
					ScrollView(.horizontal, showsIndicators: false) {
						HareGlassContainer(spacing: HareSpacing.xs) {
							HStack(spacing: HareSpacing.xs) {
								ForEach(availablePresets) { preset in
									let isSelected = trimmedSchedule.caseInsensitiveCompare(preset.expression) == .orderedSame
									Button(preset.label) {
										schedule = preset.expression
										presetSelectionCount += 1
									}
									.buttonStyle(.plain)
									.font(HareTypography.caption.weight(.medium))
									.foregroundStyle(isSelected ? HareColors.accent : HareColors.label)
									.padding(.horizontal, HareSpacing.sm)
									.padding(.vertical, HareSpacing.xs)
									.hareGlassCapsule(style: .interactive)
									.overlay(
										Capsule()
											.strokeBorder(
												isSelected
													? HareColors.accent.opacity(0.65)
													: HareColors.separator.opacity(0.3)
											)
									)
									.disabled(isSaving)
									.accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
									.accessibilityHint("Sets schedule to \(preset.expression)")
								}
							}
							.padding(.vertical, HareSpacing.xxs)
						}
					}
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
					HareDismissButton("Cancel") { dismiss() }
						.disabled(isSaving)
				}
				ToolbarItem(placement: .confirmationAction) {
					if isSaving {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Saving Schedule")
					} else {
						Button("Save") { Task { await save() } }
							.disabled(!canSave)
							.keyboardShortcut("s", modifiers: .command)
					}
				}
			}
			.interactiveDismissDisabled(isSaving)
			.alert("Couldn't Save Schedule", isPresented: $showsSaveError) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(saveError ?? "")
			}
			.hareSensoryFeedback(.selection, trigger: presetSelectionCount)
			.sensoryFeedback(.error, trigger: showsSaveError) { _, shown in
				shown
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
