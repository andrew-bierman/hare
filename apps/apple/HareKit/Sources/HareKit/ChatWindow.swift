/// The newest part of a thread, which is all the chat draws. Its rows aren't lazy, so drawing hundreds at once
/// would make opening a long conversation slow.
public struct ChatWindow: Equatable, Sendable {
	private let step: Int
	/// The oldest message drawn, once the reader has scrolled up. Until then the window moves along with new ones.
	private var firstID: String?

	public init(step: Int = ChatSession.pageSize) {
		self.step = step
	}

	public func visible(in messages: [UIMessage]) -> [UIMessage] {
		Array(messages[start(in: messages)...])
	}

	public func hidesEarlier(in messages: [UIMessage]) -> Bool {
		start(in: messages) > 0
	}

	/// Keeps the oldest drawn message in place, so a new one below doesn't push it out while it is being read.
	public mutating func hold(in messages: [UIMessage]) {
		guard firstID == nil, !messages.isEmpty else { return }
		firstID = messages[start(in: messages)].id
	}

	/// Draws one more step of earlier messages.
	public mutating func extend(in messages: [UIMessage]) {
		guard !messages.isEmpty else { return }
		firstID = messages[max(0, start(in: messages) - step)].id
	}

	public mutating func reset() {
		firstID = nil
	}

	private func start(in messages: [UIMessage]) -> Int {
		messages.firstIndex { $0.id == firstID } ?? max(0, messages.count - step)
	}
}
