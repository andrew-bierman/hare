import HareKit
import SwiftUI

/// Lists an agent's saved DAG workflows and recent runs, starts new runs, cancels active runs,
/// and approves or rejects waiting approval steps.
struct WorkflowsSheet: View {
	let orgID: Org.ID
	let agent: Agent
	let initialWorkflows: [AgentWorkflowOption]
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var workflows: [AgentWorkflowOption] = []
	@State private var runs: [WorkflowRunSummary] = []
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var showsStartSheet = false
	@State private var path: [String] = []

	private var hasActiveRuns: Bool {
		runs.contains { $0.status.isActive }
	}

	var body: some View {
		NavigationStack(path: $path) {
			List {
				if !workflows.isEmpty {
					Section {
						ForEach(workflows) { workflow in
							DisclosureGroup {
								if workflow.steps.isEmpty {
									Text("No steps configured.")
										.font(.caption)
										.foregroundStyle(.secondary)
								} else {
									ForEach(Array(workflow.steps.enumerated()), id: \.element.id) { index, step in
										VStack(alignment: .leading, spacing: 4) {
											HStack(spacing: 6) {
												Text("\(index + 1). \(step.id)")
													.font(.subheadline.weight(.medium))
												Text(step.type)
													.font(.caption2)
													.padding(.horizontal, 6)
													.padding(.vertical, 2)
													.background(.quaternary, in: Capsule())
												Spacer(minLength: 4)
												if let next = step.next {
													Text("→ \(next)")
														.font(.caption)
														.foregroundStyle(.secondary)
												}
											}
											if let prompt = step.prompt {
												Text(prompt)
													.font(.caption)
													.foregroundStyle(.secondary)
													.lineLimit(2)
											}
										}
										.padding(.vertical, 2)
									}
								}
							} label: {
								HStack(spacing: 10) {
									VStack(alignment: .leading, spacing: 2) {
										Text(workflow.name)
											.font(.body.weight(.medium))
										if let description = workflow.description {
											Text(description)
												.font(.caption)
												.foregroundStyle(.secondary)
												.lineLimit(2)
										}
									}
									Spacer(minLength: 8)
									Text(workflow.stepCount == 1 ? "1 step" : "\(workflow.stepCount) steps")
										.font(.caption)
										.foregroundStyle(.secondary)
								}
							}
						}
					} header: {
						Text("Saved Workflows")
					}
				}

				Section {
					ForEach(runs) { run in
						NavigationLink(value: run.runId) {
							WorkflowRunSummaryRow(run: run)
						}
					}
				} header: {
					Text("Recent Runs")
				} footer: {
					if !runs.isEmpty {
						Text("Runs belong to your account on this agent. Open a waiting run to approve or reject steps.")
					}
				}

				if let loadError {
					Section {
						Label(loadError, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
						Button("Try Again", systemImage: "arrow.clockwise") {
							Task { await load() }
						}
					}
				}
			}
			.overlay {
				if runs.isEmpty && workflows.isEmpty {
					if isLoading {
						ProgressView("Loading Workflows…")
					} else if loadError == nil {
						ContentUnavailableView {
							Label("No Workflows Yet", systemImage: "point.3.connected.trianglepath.dotted")
						} description: {
							Text("Saved DAG workflows and their runs will appear here.")
						}
					}
				}
			}
			.navigationTitle("Workflows")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.navigationDestination(for: String.self) { runID in
				WorkflowRunDetailView(orgID: orgID, agent: agent, runID: runID) { updated in
					upsertRunSummary(updated.summary)
				}
			}
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Done")
				}
				ToolbarItemGroup(placement: .primaryAction) {
					Button("Refresh", systemImage: "arrow.clockwise") {
						Task { await load() }
					}
					.labelStyle(.iconOnly)
					.accessibilityLabel("Refresh")
					.disabled(isLoading)
					if !workflows.isEmpty {
						Button("Run", systemImage: "play") {
							showsStartSheet = true
						}
					}
				}
			}
			.sheet(isPresented: $showsStartSheet) {
				StartWorkflowSheet(
					orgID: orgID,
					agent: agent,
					workflows: workflows
				) { started in
					upsertRunSummary(started.summary)
					path.append(started.runId)
				}
			}
			.task {
				workflows = initialWorkflows
				await load()
			}
			.task(id: hasActiveRuns) {
				guard hasActiveRuns else { return }
				let clock = ContinuousClock()
				while !Task.isCancelled {
					try? await clock.sleep(for: .seconds(2))
					guard !Task.isCancelled else { break }
					await refreshRunsSilently()
				}
			}
		}
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		#if os(macOS)
			.frame(minWidth: 480, minHeight: 440)
		#endif
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		do {
			async let fetchedRuns = app.client.listWorkflowRuns(orgId: orgID, agentId: agent.id, limit: 20)
			if workflows.isEmpty {
				if let def = try? await app.client.agentDefinition(orgId: orgID, agentId: agent.id) {
					workflows = AgentWorkflowOption.extract(from: def.definition)
				}
			}
			runs = try await fetchedRuns
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func refreshRunsSilently() async {
		if let updated = try? await app.client.listWorkflowRuns(orgId: orgID, agentId: agent.id, limit: 20) {
			runs = updated
		}
	}

	@MainActor
	private func upsertRunSummary(_ summary: WorkflowRunSummary) {
		if let index = runs.firstIndex(where: { $0.runId == summary.runId }) {
			runs[index] = summary
		} else {
			runs.insert(summary, at: 0)
		}
	}
}

private struct WorkflowRunSummaryRow: View {
	let run: WorkflowRunSummary

	var body: some View {
		VStack(alignment: .leading, spacing: 4) {
			HStack(alignment: .firstTextBaseline, spacing: 8) {
				Text(run.workflow)
					.font(.body.weight(.medium))
					.lineLimit(1)
				Spacer(minLength: 8)
				WorkflowStatusBadge(label: run.status.displayLabel, tone: statusTone(for: run.status))
			}
			HStack(spacing: 8) {
				Text(run.trigger.displayLabel)
				Text("·")
				Text(run.createdDate, style: .relative)
				if run.costMicroUsd > 0 {
					Text("·")
					Text(Price.usd(run.costMicroUsd))
				}
			}
			.font(.caption)
			.foregroundStyle(.secondary)
			if let error = run.error, !error.isEmpty {
				Text(error)
					.font(.caption)
					.foregroundStyle(.red)
					.lineLimit(2)
			}
		}
		.padding(.vertical, 2)
	}
}

private struct StartWorkflowSheet: View {
	let orgID: Org.ID
	let agent: Agent
	let workflows: [AgentWorkflowOption]
	let onStarted: (WorkflowRunDetail) -> Void
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var selectedWorkflow = ""
	@State private var input = ""
	@State private var isStarting = false
	@State private var error: String?

	private var canStart: Bool {
		!selectedWorkflow.isEmpty && !isStarting
	}

	var body: some View {
		NavigationStack {
			Form {
				Section("Workflow") {
					Picker("Workflow", selection: $selectedWorkflow) {
						ForEach(workflows) { workflow in
							Text(workflow.name).tag(workflow.name)
						}
					}
					if let description = workflows.first(where: { $0.name == selectedWorkflow })?.description {
						Text(description)
							.font(.caption)
							.foregroundStyle(.secondary)
					}
				}
				Section {
					TextField("Input", text: $input, prompt: Text("What should this run work on?"), axis: .vertical)
						.lineLimit(3...10)
						.disabled(isStarting)
				} header: {
					Text("Input")
				} footer: {
					Text("Passed to the workflow's first step. Optional if the workflow needs no input.")
				}
				if let error {
					Section {
						Label(error, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
					}
				}
			}
			.formStyle(.grouped)
			.navigationTitle("Run Workflow")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Cancel", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Cancel")
						.disabled(isStarting)
				}
				ToolbarItem(placement: .confirmationAction) {
					Button("Start", systemImage: "play.fill") { Task { await start() } }
						.disabled(!canStart)
				}
			}
			.onAppear {
				if selectedWorkflow.isEmpty {
					selectedWorkflow = workflows.first?.name ?? ""
				}
			}
		}
		#if os(macOS)
			.frame(minWidth: 420, minHeight: 320)
		#endif
	}

	@MainActor
	private func start() async {
		guard canStart else { return }
		isStarting = true
		defer { isStarting = false }
		do {
			let run = try await app.client.startWorkflowRun(
				orgId: orgID,
				agentId: agent.id,
				workflow: selectedWorkflow,
				input: input,
				idempotencyKey: UUID().uuidString)
			onStarted(run)
			dismiss()
		} catch {
			self.error = error.localizedDescription
		}
	}
}

private struct WorkflowRunDetailView: View {
	let orgID: Org.ID
	let agent: Agent
	let runID: String
	let onUpdated: (WorkflowRunDetail) -> Void
	@Environment(AppModel.self) private var app
	@State private var run: WorkflowRunDetail?
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var isCancelling = false
	@State private var decidingStepID: String?
	@State private var approvalReasons: [String: String] = [:]

	private var isActive: Bool {
		run?.status.isActive ?? false
	}

	var body: some View {
		Group {
			if let run {
				List {
					Section("Run") {
						LabeledContent("Status") {
							WorkflowStatusBadge(label: run.status.displayLabel, tone: statusTone(for: run.status))
						}
						LabeledContent("Trigger", value: run.trigger.displayLabel)
						LabeledContent("Started") {
							Text(run.createdDate, style: .relative)
						}
						if run.costMicroUsd > 0 {
							LabeledContent("Cost", value: Price.usd(run.costMicroUsd))
						}
						if !run.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
							VStack(alignment: .leading, spacing: 4) {
								Text("Input")
									.font(.caption)
									.foregroundStyle(.secondary)
								Text(run.input)
									.font(.callout)
									.textSelection(.enabled)
							}
						}
						if let error = run.error, !error.isEmpty {
							Label(error, systemImage: "exclamationmark.triangle")
								.foregroundStyle(.red)
						}
					}

					Section("Steps") {
						ForEach(run.steps) { step in
							WorkflowStepCard(
								step: step,
								reason: Binding(
									get: { approvalReasons[step.id] ?? "" },
									set: { approvalReasons[step.id] = $0 }
								),
								isDeciding: decidingStepID == step.id,
								onDecide: { approved in
									Task { await decide(stepID: step.id, approved: approved) }
								}
							)
						}
					}
				}
			} else if let loadError {
				ContentUnavailableView {
					Label("Couldn't Load Run", systemImage: "exclamationmark.triangle")
				} description: {
					Text(loadError)
				} actions: {
					Button("Try Again", systemImage: "arrow.clockwise") { Task { await load() } }
				}
			} else {
				ProgressView("Loading Run…")
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			}
		}
		.navigationTitle(run?.workflow ?? "Workflow Run")
		#if os(iOS)
			.navigationBarTitleDisplayMode(.inline)
		#endif
		.toolbar {
			ToolbarItemGroup(placement: .primaryAction) {
				Button("Refresh", systemImage: "arrow.clockwise") {
					Task { await load() }
				}
				.labelStyle(.iconOnly)
				.accessibilityLabel("Refresh")
				.disabled(isLoading)
				if run?.status.isActive == true {
					Button("Cancel Run", systemImage: "stop.circle", role: .destructive) {
						Task { await cancel() }
					}
					.disabled(isCancelling)
				}
			}
		}
		.alert(
			"Workflow Action Failed",
			isPresented: Binding(
				get: { actionError != nil },
				set: { if !$0 { actionError = nil } }
			)
		) {
			Button("OK", role: .cancel) {}
		} message: {
			Text(actionError ?? "")
		}
		.task(id: runID) {
			await load()
		}
		.task(id: isActive) {
			guard isActive else { return }
			let clock = ContinuousClock()
			while !Task.isCancelled {
				try? await clock.sleep(for: .seconds(2))
				guard !Task.isCancelled else { break }
				if let updated = try? await app.client.getWorkflowRun(
					orgId: orgID, agentId: agent.id, runId: runID)
				{
					run = updated
					onUpdated(updated)
				}
			}
		}
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		do {
			let fetched = try await app.client.getWorkflowRun(
				orgId: orgID, agentId: agent.id, runId: runID)
			run = fetched
			onUpdated(fetched)
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func cancel() async {
		guard !isCancelling else { return }
		isCancelling = true
		defer { isCancelling = false }
		do {
			let updated = try await app.client.cancelWorkflowRun(
				orgId: orgID, agentId: agent.id, runId: runID)
			run = updated
			onUpdated(updated)
		} catch {
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func decide(stepID: String, approved: Bool) async {
		guard decidingStepID == nil else { return }
		decidingStepID = stepID
		defer { decidingStepID = nil }
		do {
			let updated = try await app.client.decideWorkflowApproval(
				orgId: orgID,
				agentId: agent.id,
				runId: runID,
				stepId: stepID,
				approved: approved,
				reason: approvalReasons[stepID])
			run = updated
			onUpdated(updated)
		} catch {
			actionError = error.localizedDescription
		}
	}
}

private struct WorkflowStepCard: View {
	let step: WorkflowStepRun
	@Binding var reason: String
	let isDeciding: Bool
	let onDecide: (Bool) -> Void

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			HStack(alignment: .firstTextBaseline, spacing: 8) {
				Text(step.id)
					.font(.body.weight(.medium))
				Text(step.type.rawValue)
					.font(.caption2)
					.foregroundStyle(.secondary)
				Spacer(minLength: 8)
				WorkflowStatusBadge(label: step.statusLabel, tone: stepStatusTone(for: step))
			}

			if let text = step.text, !text.isEmpty {
				Text(text)
					.font(.callout)
					.textSelection(.enabled)
			}

			if let output = step.output, output != .null {
				Text(output.prettyString)
					.font(.caption.monospaced())
					.foregroundStyle(.secondary)
					.textSelection(.enabled)
			}

			if let error = step.error, !error.isEmpty {
				Label(error, systemImage: "exclamationmark.triangle")
					.font(.caption)
					.foregroundStyle(.red)
			}

			if step.costMicroUsd > 0 {
				Text("Cost: \(Price.usd(step.costMicroUsd))")
					.font(.caption)
					.foregroundStyle(.secondary)
			}

			if step.isAwaitingApproval {
				VStack(alignment: .leading, spacing: 8) {
					TextField("Optional note", text: $reason, axis: .vertical)
						.lineLimit(1...4)
						.textFieldStyle(.roundedBorder)
						.disabled(isDeciding)
					HStack(spacing: 10) {
						Button("Approve", systemImage: "checkmark.circle.fill") {
							onDecide(true)
						}
						.buttonStyle(.borderedProminent)
						.disabled(isDeciding)

						Button("Reject", systemImage: "xmark.circle", role: .destructive) {
							onDecide(false)
						}
						.buttonStyle(.bordered)
						.disabled(isDeciding)
					}
				}
				.padding(.top, 4)
			}
		}
		.padding(.vertical, 4)
	}
}

private enum StatusTone {
	case neutral
	case active
	case warning
	case positive
	case destructive

	var color: Color {
		switch self {
		case .neutral: .secondary
		case .active: .blue
		case .warning: .orange
		case .positive: .green
		case .destructive: .red
		}
	}
}

private struct WorkflowStatusBadge: View {
	let label: String
	let tone: StatusTone

	var body: some View {
		Text(label)
			.font(.caption.weight(.medium))
			.foregroundStyle(tone.color)
			.padding(.horizontal, 8)
			.padding(.vertical, 2)
			.background(tone.color.opacity(0.14), in: Capsule())
	}
}

private func statusTone(for status: WorkflowRunStatus) -> StatusTone {
	switch status {
	case .queued, .running: .active
	case .waiting: .warning
	case .completed: .positive
	case .failed: .destructive
	case .cancelled: .neutral
	}
}

private func stepStatusTone(for step: WorkflowStepRun) -> StatusTone {
	switch step.status {
	case .pending, .skipped, .cancelled: .neutral
	case .running: .active
	case .waiting: .warning
	case .completed: .positive
	case .failed: .destructive
	}
}
