import XCTest

/// Long words, wide code, a wide table and long tool output must wrap or scroll inside the screen, at the
/// default text size and at the largest one. Each pass keeps its screenshots for review.
final class WideContentUITests: XCTestCase {
	@MainActor
	func testWideThreadFitsAtDefaultText() throws {
		try checkThread(named: "default")
	}

	#if os(iOS)
		@MainActor
		func testWideThreadFitsAtLargestText() throws {
			try checkThread(named: "largest", arguments: HareUITestSupport.largestTextArguments, pages: 14)
		}

		@MainActor
		func testWideThreadFitsInDarkMode() throws {
			XCUIDevice.shared.appearance = .dark
			defer { XCUIDevice.shared.appearance = .light }
			try checkThread(named: "dark")
		}
	#endif

	/// Send is quiet until there is something to send, then clearly on.
	@MainActor
	func testSendTurnsOnWithText() throws {
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareAIDataSharingAcknowledged", "YES", "-HareStubWideThread", "YES", "-HareSelectAgent", "agent_assistant",
		]
		app.launch()
		defer { app.terminate() }
		#if os(macOS)
			resizeWindow(of: app)
		#endif
		let send = element("chatSend", in: app)
		XCTAssertTrue(send.waitForExistence(timeout: 20))
		XCTAssertFalse(send.isEnabled, "There is nothing to send yet")
		let field = app.descendants(matching: .any)
			.matching(NSPredicate(format: "placeholderValue == %@", "Message")).firstMatch
		XCTAssertTrue(field.waitForExistence(timeout: 5))
		select(field)
		field.typeText("Post it on Friday morning instead")
		XCTAssertTrue(send.isEnabled, "Text should turn Send on")
		attachScreenshot("chat-typing-0", of: app, in: self)
	}

	@MainActor
	private func checkThread(named name: String, arguments: [String] = [], pages: Int = 6) throws {
		continueAfterFailure = true
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + arguments + [
			"-HareAIDataSharingAcknowledged", "YES", "-HareStubWideThread", "YES", "-HareSelectAgent", "agent_assistant",
		]
		app.launch()
		defer { app.terminate() }
		XCTAssertTrue(element("chatMoreMenu", in: app).waitForExistence(timeout: 20), "The chat should open")
		let reply = app.staticTexts["I can post it once you approve."]
		XCTAssertTrue(reply.waitForExistence(timeout: 10))
		XCTAssertTrue(
			app.staticTexts["Full name: tool_slack1_send_message"].waitForExistence(timeout: 5),
			"An approval should say which connected app's tool runs")
		#if os(macOS)
			resizeWindow(of: app)
		#endif
		#if os(iOS)
			if arguments.isEmpty {
				XCTAssertLessThan(reply.frame.height, 80, "This pass should run at the default text size")
			} else {
				XCTAssertGreaterThan(reply.frame.height, 100, "This pass should run at the largest text size")
			}
		#endif

		// The thread opens at its end, so walk up.
		var openedActivity = false
		for page in 0..<pages {
			attachScreenshot("chat-\(name)-\(page)", of: app, in: self)
			let activity = app.descendants(matching: .any)
				.matching(NSPredicate(format: "label == %@", "Reasoning · 2 tools")).firstMatch
			if !openedActivity, activity.exists, activity.isHittable {
				openedActivity = true
				select(activity)
				RunLoop.current.run(until: Date().addingTimeInterval(1))
				attachScreenshot("chat-\(name)-\(page)-activity", of: app, in: self)
			}
			try assertNothingRunsOffScreen(in: app, "chat, \(name) text, page \(page)")
			#if os(macOS)
				// The sidebar scrolls too, so point at the conversation.
				app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
					.scroll(byDeltaX: 0, deltaY: 400)
			#else
				let thread = app.windows.firstMatch
				let start = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.25))
				let end = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.7))
				start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
			#endif
		}
		XCTAssertTrue(openedActivity, "The reasoning and tools should open")
	}
}

/// Fails for each text, button or image that starts or ends outside the window. Content inside a scroll view
/// that is itself inside another one (code, tables) may be wider: there only the inner scroll view must fit.
@MainActor
func assertNothingRunsOffScreen(
	in app: XCUIApplication, _ screen: String, file: StaticString = #filePath, line: UInt = #line
) throws {
	let window = app.windows.firstMatch.frame
	let scrolling: Set<XCUIElement.ElementType> = [.scrollView, .collectionView, .table]
	let checked: Set<XCUIElement.ElementType> = [.staticText, .button, .image, .textView, .textField]

	func walk(_ node: any XCUIElementSnapshot, scrollDepth: Int) {
		let isScroller = scrolling.contains(node.elementType)
		let isInner = isScroller && scrollDepth > 0
		#if os(iOS)
			// iOS 26.5 on an iPad exposes the blur behind its bars as a nameless image that hangs past both sides
			// and the top or bottom of the screen.
			let isSystemBlur = UIDevice.current.userInterfaceIdiom == .pad && node.elementType == .image
				&& node.label.isEmpty && node.identifier.isEmpty
				&& node.frame.minX < window.minX && node.frame.maxX > window.maxX
				&& (node.frame.minY < window.minY || node.frame.maxY > window.maxY)
		#else
			let isSystemBlur = false
		#endif
		if checked.contains(node.elementType) || isInner, !isSystemBlur, node.frame.intersects(window) {
			XCTAssertTrue(
				node.frame.minX >= window.minX - 1 && node.frame.maxX <= window.maxX + 1,
				"\"\(node.label.prefix(60))\" runs off the \(screen): \(node.frame) in \(window)",
				file: file, line: line)
		}
		if isInner { return }
		for child in node.children { walk(child, scrollDepth: scrollDepth + (isScroller ? 1 : 0)) }
	}
	walk(try app.snapshot(), scrollDepth: 0)
}
