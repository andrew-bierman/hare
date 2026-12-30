import HareKit
import HareUI
import SwiftUI

struct StartWorkflowSheet: View {
	let orgID: Org.ID
	let agent: Agent
	let workflows: [AgentWorkflowOption]
	let onStarted: (WorkflowRunDetail) -> Void
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var selectedWorkflow = ""
	@State private var input = ""
	@State private var showsStepGraph = false
	@State private var isStarting = false
	@State private var error: String?
	@ScaledMetric(relativeTo: .body) private var graphHeight: CGFloat = 220

	private var selectedOption: AgentWorkflowOption? {
		workflows.first { $0.name == selectedWorkflow }
	}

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
					if let description = selectedOption?.description {
						Text(description)
							.font(HareTypography.caption)
							.foregroundStyle(.secondary)
					}
					if let steps = selectedOption?.steps, !steps.isEmpty {
						DisclosureGroup("Preview Steps (\(steps.count))", isExpanded: $showsStepGraph) {
							HareAIWorkflowCanvas(graph: HareWorkflowGraph.from(steps: steps))
								.equatable()
								.frame(height: graphHeight)
								.padding(.vertical, HareSpacing.xs)
						}
						.accessibilityIdentifier("startWorkflowStepGraphToggle")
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
						HareInlineErrorView(error)
					}
				}
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("Run Workflow")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton("Cancel") { dismiss() }
						.disabled(isStarting)
				}
				ToolbarItem(placement: .confirmationAction) {
					if isStarting {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Starting Workflow")
					} else {
						Button("Start", systemImage: "play.fill") { Task { await start() } }
							.disabled(!canStart)
							.keyboardShortcut(.return, modifiers: .command)
					}
				}
			}
			.interactiveDismissDisabled(isStarting)
			.hareSensoryFeedback(.selection, trigger: selectedWorkflow)
			.hareSensoryFeedback(.selection, trigger: showsStepGraph)
			.sensoryFeedback(.error, trigger: error) { _, err in
				err != nil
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
