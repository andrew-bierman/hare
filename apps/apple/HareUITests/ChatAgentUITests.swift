import XCTest

/// Chat and agent settings flows: consent gate, composer, stub reply, and AgentSettingsView.
final class ChatAgentUITests: XCTestCase {
	@MainActor
	func testChatConsentDeclineKeepsSendingOffAndReviewReopens() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "NO"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		let consentTitle = app.navigationBars["AI Data Sharing"]
		XCTAssertTrue(
			consentTitle.waitForExistence(timeout: 10),
			"First chat open should present the AI data-sharing consent sheet")
		XCTAssertTrue(
			elementLabeled("Privacy Policy", in: app).waitForExistence(timeout: 5),
			"Consent sheet should link to the privacy policy")
		let agree = app.buttons["Agree and Continue"]
		let notNow = app.buttons["Not Now"]
		scrollSheetToVisible(notNow, in: app)
		attachScreenshot("chat-0-consent", of: app, in: self)
		XCTAssertTrue(agree.exists, "Consent sheet should offer Agree")
		XCTAssertTrue(notNow.exists && notNow.isHittable, "Consent sheet should offer Not Now")

		notNow.tap()
		XCTAssertTrue(waitForDisappearance(of: consentTitle, timeout: 8), "Declining should dismiss the sheet")
		XCTAssertTrue(
			app.staticTexts["Chat and Voice Are Off"].waitForExistence(timeout: 5),
			"Declining should leave the empty thread saying chat is off")
		XCTAssertTrue(app.buttons["Review"].exists, "The thread should offer Review")

		let send = app.buttons["Send"]
		XCTAssertTrue(send.waitForExistence(timeout: 5), "Composer should show its Send button")
		XCTAssertFalse(send.isEnabled, "Send should stay disabled without consent")

		let composer = waitForMessageComposer(in: app)
		XCTAssertTrue(composer.exists, "Composer field should be present")
		focusAndType("Blocked message", into: composer, in: app)
		XCTAssertFalse(send.isEnabled, "Typing without consent should not enable Send")

		app.buttons["Review"].tap()
		XCTAssertTrue(consentTitle.waitForExistence(timeout: 8), "Review should reopen the consent sheet")
		let agreeAgain = app.buttons["Agree and Continue"]
		let notNowAgain = app.buttons["Not Now"]
		scrollSheetToVisible(notNowAgain, in: app)
		XCTAssertTrue(agreeAgain.exists, "Reopened consent sheet should offer Agree")
		XCTAssertTrue(notNowAgain.exists && notNowAgain.isHittable, "Reopened consent sheet should offer Not Now")
		notNowAgain.tap()
		XCTAssertTrue(
			app.staticTexts["Chat and Voice Are Off"].waitForExistence(timeout: 5),
			"Declining again should still say chat is off")
		XCTAssertFalse(send.isEnabled, "Send should still be disabled after declining again")
	}

	@MainActor
	func testChatAcceptanceSendsMessageAndShowsStubReply() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		agreeToAIConsentIfNeeded(in: app)

		let composer = waitForMessageComposer(in: app)
		XCTAssertTrue(composer.exists, "Chat should show the message composer")
		let send = app.buttons["Send"]
		XCTAssertTrue(send.exists, "Chat should show Send")
		XCTAssertFalse(send.isEnabled, "Send should be disabled while the draft is empty")

		focusAndType("Hello stub", into: composer, in: app)
		XCTAssertTrue(waitForEnabled(send, timeout: 8), "Send should enable once signed-in and connected")
		RunLoop.current.run(until: Date().addingTimeInterval(0.4))
		send.tap()
		XCTAssertTrue(waitForDisabled(element("chatSend", in: app), timeout: 8), "Send should disable again after the draft is sent")

		let reply = app.descendants(matching: .any)
			.matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Hello from the", "Hello from the"))
			.firstMatch
		let userMessage = app.descendants(matching: .any)
			.matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Hello stub", "Hello stub"))
			.firstMatch
		// Pull the thread back into view (and dismiss the keyboard) before asserting on the rows.
		revealThreadMessages(in: app)
		if !reply.waitForExistence(timeout: 4) {
			revealThreadMessages(in: app)
		}
		XCTAssertTrue(
			reply.waitForExistence(timeout: 8),
			"StubChatSocket should deliver the assistant reply into the thread")
		XCTAssertTrue(userMessage.waitForExistence(timeout: 5), "The user message should stay in the thread")
	}

	/// Notices live in the toolbar or in the thread: nothing may sit between the navigation bar and the chat.
	@MainActor
	func testNothingIsPinnedAboveTheThread() throws {
		let app = launchSignedInApp(
			extraArguments: [
				"-HareAIDataSharingAcknowledged", "YES", "-HareStubMcpServers", "YES", "-HareStubFirstReplyFails", "YES",
			])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		let bar = app.navigationBars["Assistant"]
		// The servers have loaded, so a banner would be showing by now.
		let attention = bar.buttons["chatMoreMenu"]
		XCTAssertTrue(
			waitForLabel("More, needs attention", of: attention),
			"The More menu should flag that something needs the member")
		assertNoConnectedAppsBanner(in: app)

		let composer = waitForMessageComposer(in: app)
		focusAndType("Hello stub", into: composer, in: app)
		let send = app.buttons["Send"]
		XCTAssertTrue(waitForEnabled(send))
		send.tap()
		let retry = app.scrollViews.buttons["Retry"]
		XCTAssertTrue(retry.waitForExistence(timeout: 10), "Retry should follow the failure inside the thread")

		let thread = app.scrollViews.containing(.button, identifier: "Retry").firstMatch
		XCTAssertLessThanOrEqual(
			thread.frame.minY, bar.frame.maxY + 1, "The thread should start at the navigation bar, with no bar between")
		assertNoConnectedAppsBanner(in: app)
	}

	/// Running tasks and finished results are rows in the thread; Stop ends a task where it shows.
	@MainActor
	func testRunningTaskStopsFromTheThread() throws {
		let app = launchSignedInApp(
			extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareShowTasks", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		XCTAssertTrue(
			app.scrollViews.descendants(matching: .any)["Research helper finished"].firstMatch
				.waitForExistence(timeout: 8),
			"The finished task should show as a result card")
		let stop = app.scrollViews.buttons["runningTaskStop.stub-run-1"]
		XCTAssertTrue(stop.waitForExistence(timeout: 8), "The running task should offer Stop inside the thread")
		XCTAssertTrue(waitForEnabled(stop))
		stop.tap()
		XCTAssertTrue(waitForDisappearance(of: stop), "A stopped task should leave the running rows")
	}

	/// Retry sits under the message whose turn failed. A reply that worked only offers it in its context menu.
	@MainActor
	func testRetryBelongsToTheFailedMessage() throws {
		let app = launchSignedInApp(
			extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubFirstReplyFails", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		focusAndType("Hello stub", into: waitForMessageComposer(in: app), in: app)
		let send = app.buttons["Send"]
		XCTAssertTrue(waitForEnabled(send))
		send.tap()

		let retry = app.scrollViews.buttons["Retry"]
		XCTAssertTrue(retry.waitForExistence(timeout: 10), "A failed turn should offer Retry inside the thread")
		XCTAssertEqual(app.buttons.matching(identifier: "Retry").count, 1, "Retry should show once, in the thread")
		let failure = app.scrollViews.staticTexts["The stub model failed."]
		let question = app.scrollViews.staticTexts["Hello stub"]
		XCTAssertTrue(failure.exists, "The failure should be in the thread")
		XCTAssertTrue(question.exists, "The question should stay in the thread")
		XCTAssertGreaterThanOrEqual(failure.frame.minY, question.frame.maxY, "The failure should follow its message")
		XCTAssertGreaterThanOrEqual(retry.frame.minY, failure.frame.minY, "Retry should follow the failure")

		let gap = retry.frame.minY - question.frame.maxY
		XCTAssertLessThan(gap, 120, "Retry should be next to the message that failed")

		XCTAssertTrue(waitForEnabled(retry))
		retry.tap()
		let reply = app.scrollViews.staticTexts
			.matching(NSPredicate(format: "label CONTAINS %@", "Hello from the")).firstMatch
		XCTAssertTrue(reply.waitForExistence(timeout: 10), "Retry should answer the question again")
		XCTAssertTrue(waitForDisappearance(of: retry), "A reply that worked should not show a Retry button")
		XCTAssertFalse(failure.exists, "Retrying should clear the failure")

		if !reply.isHittable { revealThreadMessages(in: app) }
		reply.press(forDuration: 1.2)
		var retryMenuItem = menuItemLabeled("Retry", in: app, timeout: 4)
		if !retryMenuItem.waitForExistence(timeout: 1) {
			// A long press right after the failed-row animation can be swallowed; retry once.
			reply.press(forDuration: 1.5)
			retryMenuItem = menuItemLabeled("Retry", in: app, timeout: 6)
		}
		XCTAssertTrue(
			retryMenuItem.waitForExistence(timeout: 5),
			"The newest reply should offer Retry in its context menu")
	}

	@MainActor
	func testAgentSettingsReachableAndInteractive() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		let chatMore = app.navigationBars["Assistant"].buttons["chatMoreMenu"]
		XCTAssertTrue(chatMore.waitForExistence(timeout: 8), "Chat should expose the More menu")
		chatMore.tap()
		let settingsButton = app.buttons["Settings"]
		XCTAssertTrue(settingsButton.waitForExistence(timeout: 8), "More menu should expose the Settings action")
		settingsButton.tap()

		let settingsNav = app.navigationBars["Assistant Settings"]
		XCTAssertTrue(settingsNav.waitForExistence(timeout: 10), "Settings sheet should open")
		XCTAssertTrue(
			app.segmentedControls.buttons["General"].waitForExistence(timeout: 10),
			"Settings should open on the General page")

		let save = app.buttons["Save"]
		XCTAssertTrue(save.exists, "Owner should see Save in AgentSettingsView")
		XCTAssertFalse(save.isEnabled, "Save should be disabled before edits")

		let toolsPage = app.segmentedControls.buttons["Tools"]
		XCTAssertTrue(toolsPage.waitForExistence(timeout: 8), "Settings should offer the Tools page")
		toolsPage.tap()
		let webSearch = app.switches["Web search"]
		XCTAssertTrue(webSearch.waitForExistence(timeout: 8), "Tools page should render the Web search toggle")
		XCTAssertTrue(webSearch.isEnabled, "Owner should be able to edit Web search")
		flipSwitch(webSearch)
		XCTAssertTrue(waitForEnabled(save, timeout: 8), "Editing a setting should enable Save")
		save.tap()
		XCTAssertTrue(waitForDisabled(save, timeout: 10), "Save should disable again after the version is saved")

		let more = app.navigationBars["Assistant Settings"].buttons["More"]
		XCTAssertTrue(more.waitForExistence(timeout: 8), "Settings should expose the More menu")
		more.tap()
		let memory = menuItemLabeled("Your Memory", in: app, timeout: 8)
		XCTAssertTrue(memory.waitForExistence(timeout: 8), "More menu should offer Your Memory")
		memory.tap()

		let memoryNav = app.navigationBars["Your Memory"]
		XCTAssertTrue(memoryNav.waitForExistence(timeout: 8), "Your Memory sheet should open")
		let memoryDone = app.navigationBars["Your Memory"].buttons["Done"]
		XCTAssertTrue(memoryDone.waitForExistence(timeout: 5), "Memory sheet should have Done")
		memoryDone.tap()
		XCTAssertTrue(waitForDisappearance(of: memoryNav, timeout: 8), "Done should close the memory sheet")

		XCTAssertTrue(settingsNav.waitForExistence(timeout: 8), "Settings should remain open after closing memory")
		app.navigationBars["Assistant Settings"].buttons["Done"].tap()
		XCTAssertTrue(waitForDisappearance(of: settingsNav, timeout: 8), "Done should close AgentSettingsView")
		XCTAssertTrue(app.navigationBars["Assistant"].waitForExistence(timeout: 8), "Should return to the chat")
		XCTAssertTrue(waitForMessageComposer(in: app, timeout: 5).exists, "Chat composer should still be there")
	}

	/// Opening a multi-screen markdown thread must land at the bottom, not halfway down estimated heights.
	@MainActor
	func testLongThreadOpensAtBottom() throws {
		let app = launchSignedInApp(
			extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubLongThread", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		let finalMessage = app.staticTexts["Final message at the very bottom of the thread."].firstMatch
		XCTAssertTrue(
			finalMessage.waitForExistence(timeout: 10),
			"Opening a long thread should land at the bottom with the newest message visible")
		XCTAssertTrue(
			finalMessage.isHittable,
			"The newest message should be visible on screen rather than offscreen below halfway")
		XCTAssertFalse(
			app.buttons["Jump to bottom"].exists,
			"Jump to bottom should stay hidden when the thread opens at the bottom")

		let openingMessage = app.staticTexts["Opening message at the very top of the thread."].firstMatch
		XCTAssertFalse(
			openingMessage.exists && openingMessage.isHittable,
			"The opening message should be scrolled off the top of a multi-screen thread")

		// Dragging up lets the reader inspect older messages and reveals Jump to bottom.
		let thread = app.scrollViews.firstMatch
		XCTAssertTrue(thread.waitForExistence(timeout: 5), "Chat transcript ScrollView should exist")
		flickTranscriptUp(in: app, velocity: .fast)
		RunLoop.current.run(until: Date().addingTimeInterval(0.35))
		flickTranscriptUp(in: app, velocity: .fast)

		let jumpToBottom = app.buttons["Jump to bottom"]
		XCTAssertTrue(
			jumpToBottom.waitForExistence(timeout: 8),
			"Scrolling up in a long thread should show Jump to bottom")
		attachScreenshot("jump-1-scrolled-up", of: app, in: self)
		jumpToBottom.tap()
		XCTAssertTrue(
			finalMessage.waitForExistence(timeout: 8) && finalMessage.isHittable,
			"Tapping Jump to bottom should return to the newest message")
		attachScreenshot("jump-2-bottom", of: app, in: self)
	}

	/// Flicking up from the bottom of a long thread must stay scrolled up after deceleration settles.
	@MainActor
	func testLongThreadAllowsScrollingUpWithoutSnappingBack() throws {
		let app = launchSignedInApp(
			extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubLongThread", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		let finalMessage = app.staticTexts["Final message at the very bottom of the thread."].firstMatch
		XCTAssertTrue(
			finalMessage.waitForExistence(timeout: 10) && finalMessage.isHittable,
			"Long thread should open at the bottom before scrolling up")

		let thread = app.scrollViews.firstMatch
		XCTAssertTrue(thread.waitForExistence(timeout: 5), "Chat transcript ScrollView should exist")

		// Flick up from the bottom (default velocity exercises tracking -> interacting -> decelerating).
		flickTranscriptUp(in: app, velocity: .default)
		RunLoop.current.run(until: Date().addingTimeInterval(0.35))
		flickTranscriptUp(in: app, velocity: .fast)

		let jumpToBottom = app.buttons["Jump to bottom"]
		XCTAssertTrue(
			jumpToBottom.waitForExistence(timeout: 8),
			"Scrolling up should reveal Jump to bottom")

		// Wait past deceleration and any deferred MainActor tasks to confirm no snap-back occurs.
		RunLoop.current.run(until: Date().addingTimeInterval(2.0))

		XCTAssertFalse(
			finalMessage.exists && finalMessage.isHittable,
			"Scrolling up must not snap back to the bottom message after deceleration settles")
		XCTAssertTrue(
			jumpToBottom.exists,
			"Jump to bottom should remain visible while the reader stays scrolled up")
	}

	/// The message field grows while the reader is scrolled up, and a reply streams in below. Either one used to be
	/// able to change the thread's height mid-scroll, which froze the app on iOS 26.5.
	@MainActor
	func testLongThreadStaysResponsiveWhileTypingAndStreaming() throws {
		try checkLongThreadStaysResponsive()
	}

	@MainActor
	func testLongThreadStaysResponsiveAtLargestText() throws {
		try checkLongThreadStaysResponsive(arguments: HareUITestSupport.largestTextArguments)
	}

	@MainActor
	private func checkLongThreadStaysResponsive(arguments: [String] = []) throws {
		let app = launchSignedInApp(
			extraArguments: [
				"-HareAIDataSharingAcknowledged", "YES", "-HareStubLongThread", "YES", "-HareStubSlowReply", "YES",
			] + arguments)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		let jumpToBottom = app.buttons["Jump to bottom"]
		flickTranscriptUp(in: app, velocity: .fast)
		XCTAssertTrue(jumpToBottom.waitForExistence(timeout: 8), "Scrolling up should reveal Jump to bottom")

		let composer = waitForMessageComposer(in: app)
		focusAndType("A message long enough to need several lines, so the field grows while the thread is scrolled up.", into: composer, in: app)
		let send = app.buttons["Send"]
		XCTAssertTrue(waitForEnabled(send, timeout: 8), "The app should still answer after the field grew")
		send.tap()

		// The reply streams for about 12 seconds.
		for _ in 0..<3 {
			flickTranscriptUp(in: app, velocity: .fast)
			XCTAssertTrue(jumpToBottom.waitForExistence(timeout: 8), "Scrolling up should work while a reply streams")
			jumpToBottom.tap()
			XCTAssertTrue(waitForDisappearance(of: jumpToBottom), "Jump to bottom should return to the newest line")
		}
		XCTAssertTrue(
			app.staticTexts["Line 60 of a slow reply."].waitForExistence(timeout: 30), "The reply should finish in view")
	}

	/// Flicks up through the transcript using window-relative coordinates so back-to-back drags
	/// do not re-query the decelerating ScrollView accessibility tree and hit XCTest's UI-query timeout.
	@MainActor
	private func flickTranscriptUp(in app: XCUIApplication, velocity: XCUIGestureVelocity) {
		let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
		let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
		start.press(forDuration: 0.02, thenDragTo: end, withVelocity: velocity, thenHoldForDuration: 0)
	}
}

@MainActor
private func waitForLabel(_ label: String, of element: XCUIElement, timeout: TimeInterval = 8) -> Bool {
	let matches = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", label), object: element)
	return XCTWaiter.wait(for: [matches], timeout: timeout) == .completed
}

/// Bench only.
final class FreezeProbe: XCTestCase {
	@MainActor
	private func go(size: String = "AccessibilityXXXL", type: String? = nil, send: Bool = false, scrollFirst: Bool = true, slow: Bool = true, _ extra: [String] = []) {
		continueAfterFailure = false
		#if os(iOS)
			if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
		#endif
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubLongThread", "YES",
			"-XLabel", String(name.split(separator: " ").last!.dropLast()), "-HareStubSlowReply", slow ? "YES" : "NO", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size,
		] + extra
		app.launch()
		defer { app.terminate() }
		XCTAssertTrue(app.staticTexts[extra.contains("-XFixedRows") ? "stub-long-24" : "Final message at the very bottom of the thread."].firstMatch.waitForExistence(timeout: 20))
		func flick() {
			let x = app.windows.firstMatch.frame.width > 700 ? 0.7 : 0.5
			#if os(macOS)
				app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.4)).scroll(byDeltaX: 0, deltaY: 900)
			#else
				app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.3)).press(
					forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.85)), withVelocity: .fast, thenHoldForDuration: 0)
			#endif
		}
		let jump = app.buttons["Jump to bottom"]
		func reveal() {
			for _ in 0..<4 { flick(); if jump.waitForExistence(timeout: 4) { return } }
			XCTFail("no arrow after 4 flicks")
		}
		if scrollFirst { reveal() }
		if let type {
			let composer = waitForMessageComposer(in: app)
			composer.tap(); composer.typeText(type)
			RunLoop.current.run(until: Date().addingTimeInterval(0.5))
		}
		if send { app.buttons["Send"].tap() }
		for _ in 0..<3 {
			reveal()
			jump.tap()
			XCTAssertTrue(waitForDisappearance(of: jump))
		}
	}
	private static let long = "A message long enough to need several lines, so the field grows while the thread is scrolled up."
	@MainActor func testFull() { go(type: Self.long, send: true) }
	@MainActor func testScrollOnly() { go() }
	@MainActor func testShortSend() { go(type: "Hi", send: true) }
	@MainActor func testShortSendFastReply() { go(type: "Hi", send: true, slow: false) }
	@MainActor func testTypeNoSend() { go(type: Self.long) }
	@MainActor func testFocusNoType() { go(type: "") }
	@MainActor func testFullNoTargets() { go(type: Self.long, send: true, ["-XNoTargets", "YES"]) }
	@MainActor func testFullNoPosition() { go(type: Self.long, send: true, ["-XNoPosition", "YES"]) }
	@MainActor func testFullXXL() { go(size: "AccessibilityXXL", type: Self.long, send: true) }
	@MainActor func testFullXL() { go(size: "AccessibilityXL", type: Self.long, send: true) }
	@MainActor func testFullL() { go(size: "AccessibilityL", type: Self.long, send: true) }
	@MainActor func testFullM() { go(size: "AccessibilityM", type: Self.long, send: true) }
	@MainActor func testFullStdXXXL() { go(size: "XXXL", type: Self.long, send: true) }
	@MainActor func testSNoTargets() { go(["-XNoTargets", "YES"]) }
	@MainActor func testSNoPosition() { go(["-XNoPosition", "YES"]) }
	@MainActor func testSNoBoth() { go(["-XNoPosition", "YES", "-XNoTargets", "YES"]) }
	@MainActor func testSNoAnchor() { go(["-XNoAnchor", "YES"]) }
	@MainActor func testSNoneOfThem() { go(["-XNoAnchor", "YES", "-XNoPosition", "YES", "-XNoTargets", "YES"]) }
	@MainActor func testSPlain() { go(["-XPlain", "YES"]) }
	@MainActor func testSXXL() { go(size: "AccessibilityXXL") }
	@MainActor func testSXL() { go(size: "AccessibilityXL") }
	@MainActor func testSL() { go(size: "AccessibilityL") }
	@MainActor func testSM() { go(size: "AccessibilityM") }
	@MainActor func testSStdXXXL() { go(size: "XXXL") }
	@MainActor func testRFixed() { go(["-XFixedRows", "YES"]) }
	@MainActor func testPNoCode() { go(["-XNoCode", "YES"]) }
	@MainActor func testPNoActivity() { go(["-XNoActivity", "YES"]) }
	@MainActor func testPNoMenu() { go(["-XNoMenu", "YES"]) }
	@MainActor func testPNoBubble() { go(["-XNoBubble", "YES"]) }
	@MainActor func testPNoSelect() { go(["-XNoSelect", "YES"]) }
	@MainActor func testPNoMd() { go(["-XNoMd", "YES"]) }
	@MainActor private func long(size: String, _ extra: [String]) {
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "200",
			"-XLabel", String(name.split(separator: " ").last!.dropLast()), "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size,
		] + extra
		app.launch()
		defer { app.terminate() }
		Thread.sleep(forTimeInterval: 10)
		for _ in 0..<12 {
			app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(
				forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85)), withVelocity: .fast, thenHoldForDuration: 0)
		}
		let shot = XCTAttachment(screenshot: app.screenshot()); shot.lifetime = .keepAlways; add(shot)
	}
	@MainActor private func stream(size: String, _ extra: [String]) {
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "200", "-HareStubSlowReply", "YES", "-XAutoSend", "YES",
			"-XLabel", String(name.split(separator: " ").last!.dropLast()), "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size,
		] + extra
		app.launch()
		defer { app.terminate() }
		Thread.sleep(forTimeInterval: 30)
		let shot = XCTAttachment(screenshot: app.screenshot()); shot.lifetime = .keepAlways; add(shot)
	}
	@MainActor func testLongStreamLazyStd() { stream(size: "L", []) }
	@MainActor func testLongStreamPlainStd() { stream(size: "L", ["-XPlain", "YES"]) }
	@MainActor func testLongStreamLazyBig() { stream(size: "AccessibilityXXXL", []) }
	@MainActor func testLongStreamPlainBig() { stream(size: "AccessibilityXXXL", ["-XPlain", "YES"]) }
	@MainActor func testLongLazyStd() { long(size: "L", []) }
	@MainActor func testLongPlainStd() { long(size: "L", ["-XPlain", "YES"]) }
	@MainActor func testLongLazyBig() { long(size: "AccessibilityXXXL", []) }
	@MainActor func testLongPlainBig() { long(size: "AccessibilityXXXL", ["-XPlain", "YES"]) }
	@MainActor func testRText() { go(["-XTextRows", "YES"]) }
}
