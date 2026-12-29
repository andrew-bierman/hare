import HareKit
import HareUI
import SwiftUI

struct BackgroundRunRow: View, Equatable {
	let run: AsyncToolRun
	@Environment(ChatSession.self) private var session: ChatSession?
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var expanded = false
	@State private var cancelling = false
	@State private var cancelError: String?
	@State private var cancelFeedbackCount = 0

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				if run.status == .running {
					ProgressView().controlSize(.small)
				} else {
					Image(systemName: icon)
						.foregroundStyle(badgeTone.foregroundColor)
						.accessibilityHidden(true)
				}
				Text(UIPart.toolTitle(run.toolName))
					.font(HareTypography.subheadline.weight(.medium))
					.lineLimit(1)
				HareBadge(statusLabel, tone: badgeTone)
				elapsedLabel
				Spacer(minLength: HareSpacing.xs)
				if run.status == .running {
					Button("Cancel", systemImage: "xmark") {
						cancelRun()
					}
					.font(HareTypography.caption)
					.buttonStyle(.bordered)
					.controlSize(.mini)
					.disabled(cancelling || session?.status != .connected)
					.accessibilityHint("Cancels the running \(UIPart.toolTitle(run.toolName)) task")
				} else if run.summary != nil || run.error != nil {
					Button(expanded ? "Hide" : "Details") {
						withAnimation(HareMotion.animation(HareMotion.snappy, reduceMotion: reduceMotion)) {
							expanded.toggle()
						}
					}
					.font(HareTypography.caption)
					.buttonStyle(.borderless)
					.accessibilityHint(expanded ? "Hides run details" : "Shows run details")
				}
			}

			if let cancelError {
				HareInlineErrorView(cancelError)
			}

			if expanded || run.error != nil || run.status == .timedOut {
				if let error = run.error {
					HareInlineErrorView(error)
				} else if run.status == .timedOut {
					HareInlineErrorView("Timed out after reaching its budget.")
				}
				if expanded, let summary = run.summary, !summary.isEmpty {
					Text(summary)
						.font(HareTypography.callout)
						.foregroundStyle(.secondary)
						.textSelection(.enabled)
				}
			}
		}
		.padding(HareSpacing.sm)
		.hareSurface(.ultraThin, cornerRadius: HareRadius.sm)
		.hareSensoryFeedback(.warning, trigger: cancelFeedbackCount)
	}

	@ViewBuilder
	private var elapsedLabel: some View {
		if run.status == .running {
			TimelineView(.periodic(from: .now, by: 1)) { context in
				Text(AsyncToolRun.elapsedText(from: run.startedAt, to: context.date.timeIntervalSince1970 * 1000))
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
					.monospacedDigit()
			}
		} else if let endedAt = run.endedAt {
			Text(AsyncToolRun.elapsedText(from: run.startedAt, to: endedAt))
				.font(HareTypography.caption)
				.foregroundStyle(.secondary)
				.monospacedDigit()
		}
	}

	private var statusLabel: String {
		switch run.status {
		case .running: "Running"
		case .completed: "Done"
		case .timedOut: "Timed out"
		case .failed: "Failed"
		case .cancelled: "Cancelled"
		}
	}

	private var badgeTone: HareBadgeTone {
		switch run.status {
		case .running: .info
		case .completed: .success
		case .timedOut, .cancelled: .warning
		case .failed: .error
		}
	}

	private var icon: String {
		switch run.status {
		case .running: "clock"
		case .completed: "checkmark.circle.fill"
		case .timedOut: "clock.badge.exclamationmark"
		case .failed: "exclamationmark.triangle.fill"
		case .cancelled: "xmark.circle"
		}
	}

	private func cancelRun() {
		guard let session, !cancelling else { return }
		cancelling = true
		cancelError = nil
		cancelFeedbackCount += 1
		Task {
			defer { cancelling = false }
			do {
				try await session.cancelAsyncTool(handleId: run.handleId)
			} catch {
				cancelError = error.localizedDescription
			}
		}
	}
}

/// A sub-agent working for a tool call: its status, progress and live text, then its answer or error.
struct SubAgentRow: View, Equatable {
	let run: SubAgentRun

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				if run.status == .running {
					ProgressView().controlSize(.small)
				} else {
					Image(systemName: icon)
						.foregroundStyle(badgeTone.foregroundColor)
						.accessibilityHidden(true)
				}
				Text(run.name)
					.font(HareTypography.subheadline.weight(.medium))
					.lineLimit(1)
				Spacer(minLength: HareSpacing.xs)
				HareBadge(statusText, tone: badgeTone)
			}
			.accessibilityElement(children: .combine)
			.accessibilityLabel("\(run.name), \(statusText)")
			if run.status == .running {
				if let progress = run.progress {
					if let fraction = progress.fraction {
						ProgressView(progress.text, value: fraction)
					} else {
						HareShimmer(progress.text)
							.font(HareTypography.caption)
					}
				}
				if !run.text.isEmpty {
					Text(run.text)
						.font(HareTypography.callout)
						.foregroundStyle(.secondary)
						.lineLimit(4)
				}
			}
			if let error = run.error {
				HareInlineErrorView(error)
			}
			if run.status == .completed, let summary = run.summary {
				Text(summary)
					.font(HareTypography.callout)
					.foregroundStyle(.secondary)
					.textSelection(.enabled)
			}
		}
		.padding(HareSpacing.sm)
		.hareSurface(.thin, cornerRadius: HareRadius.sm)
	}

	private var statusText: String {
		let status = switch run.status {
		case .running: "Working"
		case .completed: "Done"
		case .error: "Failed"
		case .aborted: "Stopped"
		case .interrupted: "Interrupted"
		}
		return run.reason.map { "\(status) (\($0))" } ?? status
	}

	private var badgeTone: HareBadgeTone {
		switch run.status {
		case .running: .info
		case .completed: .success
		case .error, .interrupted: .error
		case .aborted: .warning
		}
	}

	private var icon: String {
		switch run.status {
		case .running: "hourglass"
		case .completed: "checkmark.circle"
		case .error, .interrupted: "exclamationmark.triangle"
		case .aborted: "stop.circle"
		}
	}
}

