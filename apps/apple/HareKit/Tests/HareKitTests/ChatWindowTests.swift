import HareKit
import Testing

struct ChatWindowTests {
	private func messages(_ range: Range<Int>) -> [UIMessage] {
		range.map { UIMessage.user("\($0)", id: "\($0)") }
	}

	@Test func drawsTheNewestMessages() {
		let window = ChatWindow(step: 3)
		#expect(window.visible(in: messages(0..<10)).map(\.id) == ["7", "8", "9"])
		#expect(window.hidesEarlier(in: messages(0..<10)))
		#expect(window.visible(in: messages(0..<2)).count == 2)
		#expect(!window.hidesEarlier(in: messages(0..<3)))
		#expect(window.visible(in: []).isEmpty)
	}

	@Test func keepsTheOldestMessageWhileNewOnesArrive() {
		var window = ChatWindow(step: 3)
		window.hold(in: messages(0..<10))
		window.hold(in: messages(0..<12))
		#expect(window.visible(in: messages(0..<12)).map(\.id) == ["7", "8", "9", "10", "11"])
	}

	@Test func trimsAtTwiceTheStep() {
		var window = ChatWindow(step: 3)
		window.hold(in: messages(0..<10))
		let early = window.trim(in: messages(0..<12))
		let late = window.trim(in: messages(0..<13))
		#expect(!early)
		#expect(late)
		#expect(window.visible(in: messages(0..<13)).map(\.id) == ["10", "11", "12"])
	}

	@Test func extendsOneStepAtATime() {
		var window = ChatWindow(step: 3)
		window.extend(in: messages(0..<7))
		#expect(window.visible(in: messages(0..<7)).first?.id == "1")
		window.extend(in: messages(0..<7))
		#expect(window.visible(in: messages(0..<7)).count == 7)
		#expect(!window.hidesEarlier(in: messages(0..<7)))
	}

	@Test func extendsIntoAPageLoadedAbove() {
		var window = ChatWindow(step: 3)
		window.hold(in: messages(5..<8))
		#expect(window.visible(in: messages(0..<8)).first?.id == "5")
		window.extend(in: messages(0..<8))
		#expect(window.visible(in: messages(0..<8)).first?.id == "2")
	}

	/// Loading earlier messages replaces a compaction summary, the oldest one drawn, with the messages it covers.
	@Test func keepsThePlaceWhenTheSummaryIsReplaced() {
		var window = ChatWindow(step: 3)
		let compacted = [UIMessage.user("Summary", id: "summary")] + messages(10..<22)
		for _ in 0..<4 { window.extend(in: compacted) }
		#expect(window.visible(in: compacted).first?.id == "summary")
		window.extend(in: messages(5..<22))
		#expect(window.visible(in: messages(5..<22)).first?.id == "7")
	}

	@Test func drawsTheNewestWhenEverythingDrawnIsGone() {
		var window = ChatWindow(step: 3)
		window.hold(in: messages(0..<4))
		#expect(window.visible(in: messages(20..<30)).map(\.id) == ["27", "28", "29"])
	}
}
