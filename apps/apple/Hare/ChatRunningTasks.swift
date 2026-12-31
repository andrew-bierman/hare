import HareKit
import HareUI
import SwiftUI

/// The sub-agent runs working now, at the end of the thread, each with Stop. Finished runs show as
/// inline rows under their tool call instead.
struct ChatRunningTasks: View {
	let session: ChatSession
	let color: PersonaColor

	var body: some View {
		ForEach(session.runningSubAgentRuns) { run in
			RunningTaskRow(run: run, color: color)
				.equatable()
		}
	}
}

private struct RunningTaskRow: View, Equatable {
	let run: SubAgentRun
	let color: PersonaColor
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var stopping = false
	@State private var stopError: String?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run && lhs.color == rhs.color
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				ActivityOrb(color: color, state: .tool)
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
				.accessibilityIdentifier("runningTaskStop.\(run.id)")
			}
			if !run.text.isEmpty {
				Text(run.text)
					.font(HareTypography.callout)
					.foregroundStyle(.secondary)
					.lineLimit(4)
			}
			if let stopError {
				HareInlineErrorView(stopError)
			}
		}
		.padding(HareSpacing.sm)
		.hareSurface(.regular, cornerRadius: HareRadius.md)
		.accessibilityElement(children: .contain)
		.accessibilityLabel("\(run.name), \(run.progress?.text ?? "Working…")")
		.accessibilityIdentifier("runningTask.\(run.id)")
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
