import HareKit
import HareUI
import SwiftUI

/// Lists an agent's saved DAG workflows and recent runs, starts new runs, cancels active runs,
/// and approves or rejects waiting approval steps.
struct WorkflowsSheet: View {
	private enum RunStatusFilter: String, CaseIterable, Identifiable {
		case all = "All"
		case active = "Active"
		case completed = "Completed"
		case failed = "Failed"
		var id: String { rawValue }
	}

	let orgID: Org.ID
	let agent: Agent
	let initialWorkflows: [AgentWorkflowOption]
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var workflows: [AgentWorkflowOption] = []
	@State private var runs: [WorkflowRunSummary] = []
	@State private var searchQuery = ""
	@State private var runStatusFilter: RunStatusFilter = .all
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var showsStartSheet = false
	@State private var path: [String] = []

	private var hasActiveRuns: Bool {
		runs.contains { $0.status.isActive }
	}

	private var trimmedQuery: String {
		searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var filteredWorkflows: [AgentWorkflowOption] {
		let query = trimmedQuery
		guard !query.isEmpty else { return workflows }
		return workflows.filter { workflow in
			workflow.name.localizedStandardContains(query)
				|| (workflow.description?.localizedStandardContains(query) ?? false)
		}
	}

	private var filteredRuns: [WorkflowRunSummary] {
		let query = trimmedQuery
		return runs.filter { run in
			switch runStatusFilter {
			case .all:
				break
			case .active:
				guard run.status.isActive else { return false }
			case .completed:
				guard run.status == .completed else { return false }
			case .failed:
				guard run.status == .failed || run.status == .cancelled else { return false }
			}
			guard !query.isEmpty else { return true }
			return run.workflow.localizedStandardContains(query)
				|| run.trigger.displayLabel.localizedStandardContains(query)
				|| run.status.displayLabel.localizedStandardContains(query)
				|| (run.error?.localizedStandardContains(query) ?? false)
		}
	}

	var body: some View {
		NavigationStack(path: $path) {
			List {
				if !workflows.isEmpty {
					Section {
						if filteredWorkflows.isEmpty {
							Text("No saved workflows match \"\(trimmedQuery)\".")
								.font(HareTypography.callout)
								.foregroundStyle(.secondary)
						} else {
							ForEach(filteredWorkflows) { workflow in
								WorkflowOptionRow(workflow: workflow)
									.equatable()
							}
						}
					} header: {
						Text("Saved Workflows")
					}
				}

				Section {
					if !runs.isEmpty {
						Picker("Run Status", selection: $runStatusFilter) {
							ForEach(RunStatusFilter.allCases) { filter in
								Text(filter.rawValue).tag(filter)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityLabel("Filter runs by status")
					}
					if !runs.isEmpty && filteredRuns.isEmpty {
						VStack(alignment: .leading, spacing: HareSpacing.sm) {
							Text("No runs match the current filter.")
								.font(HareTypography.callout)
								.foregroundStyle(.secondary)
							Button("Clear Filters") {
								searchQuery = ""
								runStatusFilter = .all
							}
							.buttonStyle(.borderless)
						}
						.padding(.vertical, HareSpacing.xs)
					} else {
						ForEach(filteredRuns) { run in
							NavigationLink(value: run.runId) {
								WorkflowRunSummaryRow(run: run)
									.equatable()
							}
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
						HareInlineErrorView(loadError) {
							Task { await load() }
						}
					}
				}
			}
			.searchable(text: $searchQuery, prompt: "Search workflows or runs")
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
				let definition = runs.first(where: { $0.runId == runID }).flatMap { summary in
					workflows.first(where: { $0.name == summary.workflow })
				}
				WorkflowRunDetailView(
					orgID: orgID,
					agent: agent,
					runID: runID,
					workflowDefinition: definition
				) { updated in
					upsertRunSummary(updated.summary)
				}
			}
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
				}
				ToolbarItemGroup(placement: .primaryAction) {
					HareRefreshButton(isDisabled: isLoading) {
						Task { await load() }
					}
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
			.hareSensoryFeedback(.selection, trigger: runStatusFilter)
			.sensoryFeedback(.error, trigger: loadError) { _, error in
				error != nil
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

private struct WorkflowOptionRow: View, Equatable {
	let workflow: AgentWorkflowOption
	@State private var showsGraph = false

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.workflow == rhs.workflow
	}

	var body: some View {
		DisclosureGroup {
			if workflow.steps.isEmpty {
				Text("No steps configured.")
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			} else {
				if workflow.steps.count >= 2 {
					Picker("View", selection: $showsGraph) {
						Text("Steps").tag(false)
						Text("Graph").tag(true)
					}
					.pickerStyle(.segmented)
					.labelsHidden()
					.padding(.vertical, HareSpacing.xxs)
					.hareSensoryFeedback(.selection, trigger: showsGraph)
				}
				if showsGraph && workflow.steps.count >= 2 {
					HareAIWorkflowCanvas(graph: HareWorkflowGraph.from(steps: workflow.steps))
						.equatable()
						.frame(minHeight: 200)
						.padding(.vertical, HareSpacing.xs)
				} else {
					ForEach(Array(workflow.steps.enumerated()), id: \.element.id) { index, step in
						VStack(alignment: .leading, spacing: HareSpacing.xs) {
							HStack(spacing: HareSpacing.xs) {
								Text("\(index + 1). \(step.id)")
									.font(HareTypography.subheadline.weight(.medium))
								HareBadge(step.type, tone: .neutral)
								Spacer(minLength: HareSpacing.xs)
								if let next = step.next {
									Text("→ \(next)")
										.font(HareTypography.caption)
										.foregroundStyle(.secondary)
								}
							}
							if let prompt = step.prompt {
								Text(prompt)
									.font(HareTypography.caption)
									.foregroundStyle(.secondary)
									.lineLimit(2)
							}
						}
						.padding(.vertical, HareSpacing.xxs)
					}
				}
			}
		} label: {
			HStack(spacing: HareSpacing.sm) {
				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					Text(workflow.name)
						.font(HareTypography.body.weight(.medium))
					if let description = workflow.description {
						Text(description)
							.font(HareTypography.caption)
							.foregroundStyle(.secondary)
							.lineLimit(2)
					}
				}
				Spacer(minLength: HareSpacing.sm)
				Text(workflow.stepCount == 1 ? "1 step" : "\(workflow.stepCount) steps")
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			}
		}
	}
}

private struct WorkflowRunSummaryRow: View, Equatable {
	let run: WorkflowRunSummary

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(alignment: .firstTextBaseline, spacing: HareSpacing.sm) {
				Text(run.workflow)
					.font(HareTypography.body.weight(.medium))
					.lineLimit(1)
				Spacer(minLength: HareSpacing.sm)
				HareBadge(run.status.displayLabel, tone: workflowRunStatusTone(for: run.status))
			}
			HStack(spacing: HareSpacing.sm) {
				Text(run.trigger.displayLabel)
				Text("·")
				Text(run.createdDate, style: .relative)
				if run.costMicroUsd > 0 {
					Text("·")
					Text(Price.usd(run.costMicroUsd))
				}
			}
			.font(HareTypography.caption)
			.foregroundStyle(.secondary)
			if let error = run.error, !error.isEmpty {
				HareInlineErrorView(error)
			}
		}
		.padding(.vertical, HareSpacing.xxs)
	}
}

func workflowRunStatusTone(for status: WorkflowRunStatus) -> HareBadgeTone {
	switch status {
	case .queued, .running: .info
	case .waiting: .warning
	case .completed: .success
	case .failed: .error
	case .cancelled: .neutral
	}
}
