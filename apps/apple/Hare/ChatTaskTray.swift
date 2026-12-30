import HareKit
import HareUI
import SwiftUI

/// The sub-agent runs working now, above the composer. Only shown while at least one run is
/// running; finished runs stay as inline rows under their tool call instead.
struct ChatTaskTray: View {
	@Bindable var session: ChatSession

	var body: some View {
		VStack(spacing: HareSpacing.xs) {
			ForEach(session.runningSubAgentRuns) { run in
				TaskTrayRow(run: run)
					.equatable()
			}
		}
		.accessibilityIdentifier("taskTray")
	}
}

private struct TaskTrayRow: View, Equatable {
	let run: SubAgentRun
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var stopping = false
	@State private var stopError: String?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				ProgressView().controlSize(.small)
					.accessibilityHidden(true)
				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					Text(run.name)
						.font(HareTypography.subheadline.weight(.medium))
						.lineLimit(1)
					if let progress = run.progress {
						if let fraction = progress.fraction {
							ProgressView(progress.text, value: fraction)
								.progressViewStyle(.linear)
								.frame(maxWidth: 220)
						} else {
							Text(progress.text)
								.font(HareTypography.caption)
								.foregroundStyle(.secondary)
								.lineLimit(1)
						}
					}
				}
				Spacer(minLength: HareSpacing.xs)
				Button("Stop", systemImage: "stop.fill") {
					stop()
				}
				.buttonStyle(.bordered)
				.controlSize(.small)
				.disabled(stopping || session?.status != .connected)
				.accessibilityLabel("Stop \(run.name)")
				.accessibilityHint("Stops the running \(run.name) task")
				.accessibilityIdentifier("taskTrayStop.\(run.id)")
			}
			if let stopError {
				HareInlineErrorView(stopError)
			}
		}
		.padding(HareSpacing.sm)
		.hareSurface(.regular, cornerRadius: HareRadius.md)
		.accessibilityElement(children: .contain)
		.accessibilityLabel("\(run.name), \(run.progress?.text ?? "Working…")")
		.accessibilityIdentifier("taskTray.\(run.id)")
	}

	private func stop() {
		guard let session, !stopping else { return }
		stopping = true
		stopError = nil
		Task {
			defer { stopping = false }
			do {
				try await session.cancelTask(runId: run.id)
			} catch {
				stopError = error.localizedDescription
			}
		}
	}
}
