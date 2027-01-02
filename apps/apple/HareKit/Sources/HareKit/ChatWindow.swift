/// The newest part of a thread, which is all the chat draws. Its rows aren't lazy, so drawing hundreds at once
/// would make a long conversation slow to open and to stream into. Opening 200 messages with 30 drawn took about as
/// long as with a lazy stack, and with 50 half as long again.
public struct ChatWindow: Equatable, Sendable {
	private let step: Int
	/// The messages drawn when the window last changed. All of them, not just the oldest: a compaction, a cancelled
	/// message or a loaded page can take any one of them out of the thread.
	private var drawn: Set<String> = []

	public init(step: Int = 30) {
		self.step = step
	}

	public func visible(in messages: [UIMessage]) -> [UIMessage] {
		Array(messages[start(in: messages)...])
	}

	public func hidesEarlier(in messages: [UIMessage]) -> Bool {
		start(in: messages) > 0
	}

	/// Keeps what is drawn now, so a new message below doesn't push the oldest one out.
	public mutating func hold(in messages: [UIMessage]) {
		draw(messages[start(in: messages)...])
	}

	/// Draws one more step of earlier messages.
	public mutating func extend(in messages: [UIMessage]) {
		draw(messages[max(0, start(in: messages) - step)...])
	}

	/// Goes back to the newest messages once twice as many are drawn. Only for a reader at the bottom.
	/// Returns whether anything went.
	public mutating func trim(in messages: [UIMessage]) -> Bool {
		guard messages.count - start(in: messages) >= 2 * step else { return false }
		draw(messages.suffix(step))
		return true
	}

	private mutating func draw(_ messages: ArraySlice<UIMessage>) {
		drawn = Set(messages.map(\.id))
	}

	private func start(in messages: [UIMessage]) -> Int {
		messages.firstIndex { drawn.contains($0.id) } ?? max(0, messages.count - step)
	}
}
