import HareKit
import HareUI
import SwiftUI

struct WorkflowRunDetailView: View {
	let orgID: Org.ID
	let agent: Agent
	let runID: String
	var workflowDefinition: AgentWorkflowOption? = nil
	let onUpdated: (WorkflowRunDetail) -> Void
	@Environment(AppModel.self) private var app
	@State private var run: WorkflowRunDetail?
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var isCancelling = false
	@State private var decidingStepID: String?
	@State private var approvalReasons: [String: String] = [:]
	@State private var selectedStepID: String?
	@State private var copyFeedbackCount = 0
	@State private var approvalFeedbackCount = 0
	@State private var warningFeedbackCount = 0

	private var isActive: Bool {
		run?.status.isActive ?? false
	}

	var body: some View {
		Group {
			if let run {
				List {
					Section("Run") {
						LabeledContent("Status") {
							HareBadge(run.status.displayLabel, tone: workflowRunStatusTone(for: run.status))
						}
						.contextMenu {
							Button("Copy Run ID", systemImage: "doc.on.doc") {
								Pasteboard.copy(run.runId)
								copyFeedbackCount += 1
							}
						}
						LabeledContent("Trigger", value: run.trigger.displayLabel)
						LabeledContent("Started") {
							Text(run.createdDate, style: .relative)
						}
						if run.costMicroUsd > 0 {
							LabeledContent("Cost", value: Price.usd(run.costMicroUsd))
						}
						if !run.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
							VStack(alignment: .leading, spacing: HareSpacing.xs) {
								Text("Input")
									.font(HareTypography.caption)
									.foregroundStyle(.secondary)
								Text(run.input)
									.font(HareTypography.callout)
									.textSelection(.enabled)
							}
						}
						if let error = run.error, !error.isEmpty {
							HareInlineErrorView(error)
						}
					}

					if run.steps.count >= 2 {
						Section("Workflow Graph") {
							HareAIWorkflowCanvas(
								graph: HareWorkflowGraph.from(stepRuns: run.steps, definition: workflowDefinition),
								selectedNodeID: selectedStepID
							) { nodeID in
								selectedStepID = selectedStepID == nodeID ? nil : nodeID
							}
							.equatable()
							.groupBoxStyle(.row)
							.frame(minHeight: 220)
							.listRowInsets(EdgeInsets(top: 6, leading: 6, bottom: 6, trailing: 6))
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
							.listRowBackground(
								selectedStepID == step.id ? HareColors.accent.opacity(0.08) : nil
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
				HareRefreshButton(isDisabled: isLoading) {
					Task { await load() }
				}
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
		.sensoryFeedback(.error, trigger: actionError) { _, error in
			error != nil
		}
		.hareSensoryFeedback(.selection, trigger: copyFeedbackCount)
		.hareSensoryFeedback(.selection, trigger: selectedStepID)
		.hareSensoryFeedback(.success, trigger: approvalFeedbackCount)
		.hareSensoryFeedback(.warning, trigger: warningFeedbackCount)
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
			warningFeedbackCount += 1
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
			if approved {
				approvalFeedbackCount += 1
			} else {
				warningFeedbackCount += 1
			}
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
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			WorkflowStepContent(step: step)
				.equatable()

			if step.isAwaitingApproval {
				VStack(alignment: .leading, spacing: HareSpacing.sm) {
					TextField("Optional note", text: $reason, axis: .vertical)
						.lineLimit(1...4)
						.textFieldStyle(.roundedBorder)
						.disabled(isDeciding)
					HStack(spacing: HareSpacing.sm) {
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

						if isDeciding {
							ProgressView()
								.controlSize(.small)
						}
					}
				}
				.padding(.top, HareSpacing.xs)
			}
		}
		.padding(.vertical, HareSpacing.xs)
	}
}

private struct WorkflowStepContent: View, Equatable {
	let step: WorkflowStepRun

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.step == rhs.step
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			HStack(alignment: .firstTextBaseline, spacing: HareSpacing.sm) {
				Text(step.id)
					.font(HareTypography.body.weight(.medium))
				Text(step.type.rawValue)
					.font(HareTypography.caption2)
					.foregroundStyle(.secondary)
				Spacer(minLength: HareSpacing.sm)
				HareBadge(step.statusLabel, tone: stepStatusTone(for: step))
			}

			if let text = step.text, !text.isEmpty {
				Text(text)
					.font(HareTypography.callout)
					.textSelection(.enabled)
			}

			if let output = step.output, output != .null {
				switch output {
				case .object, .array:
					HareAICodeBlock(code: output.prettyString, languageTag: "json", showsLineNumbers: false)
						.equatable()
						.groupBoxStyle(.row)
				default:
					Text(output.string ?? output.prettyString)
						.font(HareTypography.caption.monospaced())
						.foregroundStyle(.secondary)
						.textSelection(.enabled)
				}
			}

			if let error = step.error, !error.isEmpty {
				HareInlineErrorView(error)
			}

			if step.costMicroUsd > 0 {
				Text("Cost: \(Price.usd(step.costMicroUsd))")
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			}
		}
	}
}

private func stepStatusTone(for step: WorkflowStepRun) -> HareBadgeTone {
	switch step.status {
	case .pending, .skipped, .cancelled: .neutral
	case .running: .info
	case .waiting: .warning
	case .completed: .success
	case .failed: .error
	}
}
