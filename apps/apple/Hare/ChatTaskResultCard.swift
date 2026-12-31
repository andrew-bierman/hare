import HareKit
import HareUI
import SwiftUI

/// A finished background task, left-aligned like an assistant message, never as a user bubble.
/// Collapsed by default; failed results open, as the web `TaskResultCard` does.
struct TaskResultCard: View, Equatable {
	let task: TaskResult
	let text: String
	@State private var isExpanded: Bool

	init(task: TaskResult, text: String) {
		self.task = task
		self.text = text
		_isExpanded = State(initialValue: task.isFailed)
	}

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.task == rhs.task && lhs.text == rhs.text
	}

	var body: some View {
		DisclosureGroup(isExpanded: $isExpanded) {
			let body = task.body(from: text)
			if body.isEmpty {
				EmptyView()
			} else {
				MarkdownBlockView(text: body)
					.frame(maxWidth: .infinity, alignment: .leading)
			}
		} label: {
			Label(task.title, systemImage: icon)
				.font(HareTypography.subheadline.weight(.medium))
				.foregroundStyle(task.isFailed ? HareColors.error : HareColors.label)
				.accessibilityLabel(task.title)
		}
		.padding(HareSpacing.sm)
		.hareSurface(.regular, cornerRadius: HareRadius.md)
		.accessibilityIdentifier("taskResultCard")
	}

	private var icon: String {
		switch task.status {
		case .completed: "checkmark.circle"
		case .aborted: "stop.circle"
		case .error, .interrupted: "exclamationmark.triangle"
		}
	}
}
