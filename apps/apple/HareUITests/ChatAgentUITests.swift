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

	/// Scrolling up at the largest text size used to freeze the app on iOS 26.5.
	@MainActor
	func testLongThreadScrollsToTheTopAndBackAtLargestText() throws {
		let app = launchLongThreadAtLargestText()
		defer { app.terminate() }
		try skipUnlessCompact(app)
		scrollThreadToTopAndBack(in: app)
	}

	/// The message field grows while the reader is scrolled up, and a reply streams in below.
	@MainActor
	func testLongThreadStaysResponsiveWhileTypingAndStreaming() throws {
		let app = launchLongThreadAtLargestText(extraArguments: ["-HareStubSlowReply", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		let jumpToBottom = app.buttons["Jump to bottom"]
		flickTranscriptUp(in: app, velocity: .fast)
		XCTAssertTrue(jumpToBottom.waitForExistence(timeout: 8), "Scrolling up should reveal Jump to bottom")

		let composer = waitForMessageComposer(in: app)
		focusAndType("A message long enough to need several lines, so the field grows while the thread is scrolled up.", into: composer, in: app)
		let send = app.buttons["Send"]
		XCTAssertTrue(waitForEnabled(send, timeout: 8), "The app should still answer after the field grew")
		send.tap()

		// The reply streams for about three minutes.
		for _ in 0..<3 {
			flickTranscriptUp(in: app, velocity: .fast)
			XCTAssertTrue(jumpToBottom.waitForExistence(timeout: 8), "Scrolling up should work while a reply streams")
			jumpToBottom.tap()
			XCTAssertTrue(waitForDisappearance(of: jumpToBottom), "Jump to bottom should return to the newest line")
		}
		let lastLine = app.staticTexts["Line 240 of a slow reply."]
		XCTAssertFalse(lastLine.exists, "The reply should still be streaming, or the scrolling above proved nothing")
		XCTAssertTrue(lastLine.waitForExistence(timeout: 200), "The reply should finish")
		XCTAssertTrue(waitForHittable(lastLine), "The thread should follow the reply to its end")
	}

	/// Stop ends the reply where it is: no more text arrives, and what came before stays.
	@MainActor
	func testStopEndsAReplyAndKeepsItsText() throws {
		let app = launchSignedInApp(extraArguments: [
			"-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "60", "-HareStubSlowReply", "YES",
		])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		focusAndType("Hi", into: waitForMessageComposer(in: app), in: app)
		app.buttons["Send"].tap()
		XCTAssertTrue(app.staticTexts["Line 3 of a slow reply."].waitForExistence(timeout: 20))

		let stop = app.buttons["Stop"]
		stop.tap()
		XCTAssertTrue(waitForDisappearance(of: stop, timeout: 3), "Stop should end the reply at once")
		let lines = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH 'of a slow reply.'"))
		let stopped = lines.count
		XCTAssertGreaterThanOrEqual(stopped, 3, "The text that had arrived should stay")
		// Four more lines would arrive in this time.
		Thread.sleep(forTimeInterval: 3)
		XCTAssertEqual(lines.count, stopped, "No text should arrive after Stop")
	}

	/// Returning to the bottom while a reply streams stops drawing the earlier messages before the reply ends.
	@MainActor
	func testJumpToBottomDuringAReplyReturnsToTheNewestMessages() throws {
		let app = launchSignedInApp(extraArguments: [
			"-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "60", "-HareStubSlowReply", "YES",
		])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		focusAndType("Hi", into: waitForMessageComposer(in: app), in: app)
		app.buttons["Send"].tap()
		XCTAssertTrue(app.staticTexts["Line 1 of a slow reply."].waitForExistence(timeout: 20))

		let earlier = app.staticTexts["Question 132"]
		for _ in 0..<15 where !earlier.exists {
			for _ in 0..<3 { flickTranscriptUp(in: app, velocity: .fast) }
		}
		XCTAssertTrue(earlier.exists)
		app.buttons["Jump to bottom"].tap()
		XCTAssertTrue(waitForDisappearance(of: earlier), "Earlier messages needn't stay drawn")
		XCTAssertFalse(app.staticTexts["Line 240 of a slow reply."].exists, "The reply should still be streaming")
		XCTAssertFalse(app.buttons["Jump to bottom"].exists, "The thread should follow the reply again")
	}

	/// Each time the reader reaches the top, up to 30 earlier messages appear above the one being read: first those the
	/// app already has, then those from the agent, which sends 50 at a time.
	@MainActor
	func testEarlierMessagesAppearInStepsBackToTheFirst() throws {
		// The app has messages 132 to 191 and draws 162 to 191. Questions have even numbers.
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "60"])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		XCTAssertTrue(
			app.staticTexts["Final message at the very bottom of the thread."].firstMatch.waitForExistence(timeout: 20))

		for (reading, oldest) in [(162, 132), (132, 102), (102, 82), (82, 52), (52, 32), (32, 2), (2, 0)] {
			let top = app.staticTexts["Question \(reading)"]
			var before = top.frame.minY
			var drags = 0
			for _ in 0..<25 where !app.staticTexts["Question \(oldest)"].exists {
				// Near the top, drag without momentum: a flick would carry on into the page that just loaded.
				before = top.frame.minY
				print("PROOF paging \(reading) to \(oldest): at \(Int(before)), button \(app.buttons["Load Earlier Messages"].frame)")
				drags += 1
				if drags % 6 == 0 { let s = XCTAttachment(screenshot: app.screenshot()); s.name = "paging-\(reading)-\(drags)"; s.lifetime = .keepAlways; add(s) }
				if before < -1500 {
					flickTranscriptUp(in: app, velocity: .fast)
				} else {
					dragTranscriptUp(in: app)
				}
			}
			XCTAssertTrue(app.staticTexts["Question \(oldest)"].exists, "Reaching the top should load the next page")
			// A second step would appear within this time.
			Thread.sleep(forTimeInterval: 2)
			// The drag moves it by up to two fifths of the screen, and the messages that appear by nothing.
			let moved = top.frame.minY - before
			XCTAssertTrue(
				(-20...app.frame.height * 0.4 + 60).contains(moved),
				"Question \(reading) should only move with the drag while earlier messages appear, not by \(moved)")
			if oldest > 0 {
				XCTAssertFalse(app.staticTexts["Question \(oldest - 2)"].exists, "Only one step should appear")
			}
		}
		let first = app.staticTexts["Question 0"]
		for _ in 0..<20 where !first.isHittable { flickTranscriptUp(in: app, velocity: .fast) }
		XCTAssertTrue(first.isHittable, "Scrolling up should reach the first message of the conversation")
		XCTAssertTrue(app.staticTexts["Start of the conversation"].exists)
		XCTAssertLessThan(first.frame.minY, app.staticTexts["Question 2"].frame.minY)
		XCTAssertLessThan(app.staticTexts["Question 2"].frame.minY, app.staticTexts["Question 4"].frame.minY)

		app.buttons["Jump to bottom"].tap()
		XCTAssertTrue(
			waitForHittable(app.staticTexts["Question 190"]), "Jump to bottom should return to the newest messages")
		XCTAssertTrue(waitForDisappearance(of: first), "Earlier messages needn't stay drawn")
	}

	/// Scrolling back down by hand, without the button, ends at the newest message too.
	@MainActor
	func testScrollingBackDownByHandReturnsToTheNewestMessage() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "60"])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		let newest = app.staticTexts["Question 190"]
		XCTAssertTrue(newest.waitForExistence(timeout: 20))
		for _ in 0..<40 where !app.staticTexts["Question 132"].exists { flickTranscriptUp(in: app, velocity: .fast) }
		XCTAssertTrue(app.staticTexts["Question 132"].exists)
		for _ in 0..<60 where !newest.isHittable { app.swipeUp(velocity: .fast) }
		XCTAssertTrue(newest.isHittable)
		// The newest message is short, so the thread can still be just above the bottom.
		for _ in 0..<2 { app.swipeUp() }
		XCTAssertTrue(waitForDisappearance(of: app.staticTexts["Question 132"]), "Earlier messages needn't stay drawn")
		XCTAssertTrue(newest.isHittable, "The newest message should still be on screen")
	}

	/// A thread too short to scroll stays where it is and loads earlier messages when asked.
	@MainActor
	func testShortThreadLoadsEarlierMessagesOnlyWhenAsked() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "1"])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		let last = app.staticTexts["Final message at the very bottom of the thread."].firstMatch
		XCTAssertTrue(last.waitForExistence(timeout: 20))
		Thread.sleep(forTimeInterval: 2)
		XCTAssertFalse(app.staticTexts["Question 190"].exists, "Nothing should load before the reader asks")
		// Pressing it through the accessibility tree, as VoiceOver does, brings up one step after another.
		for oldest in [162, 142, 112, 92] {
			app.buttons["Load Earlier Messages"].tap()
			XCTAssertTrue(
				app.staticTexts["Question \(oldest)"].waitForExistence(timeout: 8), "The button should bring up Question \(oldest)")
		}
	}

	/// Opens the chat directly: at this size the agent list is further down the first screen.
	@MainActor
	private func launchLongThreadAtLargestText(extraArguments: [String] = []) -> XCUIApplication {
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubLongThread", "YES",
			"-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
		] + extraArguments
		app.launch()
		XCTAssertTrue(
			app.staticTexts["Final message at the very bottom of the thread."].firstMatch.waitForExistence(timeout: 30),
			"The chat should open")
		return app
	}

	/// Flicks until the first message is on screen, so a flick that travels too little can't pass for a scroll.
	@MainActor
	private func scrollThreadToTopAndBack(in app: XCUIApplication) {
		let first = app.staticTexts["Opening message at the very top of the thread."].firstMatch
		let last = app.staticTexts["Final message at the very bottom of the thread."].firstMatch
		XCTAssertTrue(last.waitForExistence(timeout: 20))
		// Looking for the message is slow at this size, so only every few flicks.
		for _ in 0..<20 where !(first.exists && first.isHittable) {
			for _ in 0..<3 { flickTranscriptUp(in: app, velocity: .fast) }
		}
		XCTAssertTrue(first.isHittable, "Scrolling up should reach the first message")
		let jumpToBottom = app.buttons["Jump to bottom"]
		XCTAssertTrue(jumpToBottom.waitForExistence(timeout: 8))
		jumpToBottom.tap()
		XCTAssertTrue(waitForDisappearance(of: jumpToBottom), "Jump to bottom should return to the newest message")
		XCTAssertTrue(last.isHittable, "The newest message should be on screen again")
	}

	@MainActor
	private func dragTranscriptUp(in app: XCUIApplication) {
		app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(
			forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)),
			withVelocity: .default, thenHoldForDuration: 0.2)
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

/// Bench only: scroll a 24-message thread to its first message and back, at each text size.
final class FreezeProof: XCTestCase {
	@MainActor private func go(_ size: String) {
		continueAfterFailure = false
		#if os(iOS)
			if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
		#endif
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubLongThread", "YES",
			"-XLabel", String(name.split(separator: " ").last!.dropLast()),
			"-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size,
		]
		app.launch()
		defer { app.terminate() }
		let first = app.staticTexts["Opening message at the very top of the thread."].firstMatch
		let last = app.staticTexts["Final message at the very bottom of the thread."].firstMatch
		let jump = app.buttons["Jump to bottom"]
		XCTAssertTrue(last.waitForExistence(timeout: 20))
		if !last.isHittable { let s = XCTAttachment(screenshot: app.screenshot()); s.lifetime = .keepAlways; add(s); print("PROOF \(size) not at the bottom at first") }
		XCTAssertTrue(waitForHittable(last), "opens at the bottom")
		var flicks = 0
		while !(first.exists && first.isHittable), flicks < 60 {
			let x = app.windows.firstMatch.frame.width > 700 ? 0.7 : 0.5
			#if os(macOS)
				app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.4)).scroll(byDeltaX: 0, deltaY: 900)
			#else
				app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.3)).press(
					forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.8)), withVelocity: .fast, thenHoldForDuration: 0)
			#endif
			flicks += 1
		}
		XCTAssertTrue(first.isHittable, "reached the first message")
		print("PROOF \(size) reached the first message after \(flicks) flicks")
		XCTAssertTrue(jump.waitForExistence(timeout: 8))
		jump.tap()
		XCTAssertTrue(waitForDisappearance(of: jump))
		XCTAssertTrue(last.isHittable, "back at the last message")
	}
	@MainActor func testImages() {
		let file = "/Users/Shared/harelogs/downloads.log"
		func downloads() -> [String] { ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init) }
		try? "".write(toFile: file, atomically: true, encoding: .utf8)
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "92", "-XImages", "YES",
		]
		app.launch()
		defer { app.terminate() }
		Thread.sleep(forTimeInterval: 8)
		let opened = downloads()
		// Each drag brings in images that arrive 1.5 s later and make their rows taller.
		var moves: [Int] = []
		for _ in 0..<8 {
			app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(
				forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75)), withVelocity: .default, thenHoldForDuration: 0.3)
			let code = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Checked that code'")).allElementsBoundByIndex.first { $0.isHittable }
			let before = code?.frame.minY
			Thread.sleep(forTimeInterval: 3)
			if let code, let before { moves.append(Int(code.frame.minY - before)) }
		}
		print("PROOF images moved the text by \(moves) points")
		let after = downloads()
		print("PROOF images: \(opened.count) downloaded on opening, \(after.count) after 8 drags, \(Set(after).count) different")
		let shot = XCTAttachment(screenshot: app.screenshot()); shot.lifetime = .keepAlways; add(shot)
		XCTAssertLessThan(opened.count, 6)
		XCTAssertGreaterThan(after.count, opened.count)
		XCTAssertEqual(after.count, Set(after).count)
	}
	/// A picture that failed loads when it comes back on screen.
	@MainActor func testImageRetry() {
		let file = "/Users/Shared/harelogs/downloads.log"
		func count(_ n: String) -> Int { ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").split(separator: "\n").filter { $0 == n }.count }
		try? "".write(toFile: file, atomically: true, encoding: .utf8)
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "60", "-XImages", "YES", "-XFail", "YES",
		]
		app.launch()
		defer { app.terminate() }
		Thread.sleep(forTimeInterval: 8)
		func shot(_ n: String) { let s = XCTAttachment(screenshot: app.screenshot()); s.name = n; s.lifetime = .keepAlways; add(s) }
		shot("failed")
		XCTAssertEqual(count("picture-190.png"), 1)
		func drag(_ a: Double, _ b: Double) {
			app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: a)).press(
				forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: b)), withVelocity: .default, thenHoldForDuration: 0.3)
		}
		for _ in 0..<4 { drag(0.3, 0.75) }
		for _ in 0..<5 { drag(0.75, 0.3) }
		Thread.sleep(forTimeInterval: 4)
		shot("retried")
		XCTAssertEqual(count("picture-190.png"), 2)
	}
	/// Where the rows are before and after each step of earlier messages and while a reply grows, as the app sees it.
	@MainActor private func positions(_ size: String, hold: String = "") {
		let file = "/Users/Shared/harelogs/positions.log"
		func lines() -> [String] { ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init) }
		try? "".write(toFile: file, atomically: true, encoding: .utf8)
		let app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + [
			"-HareSelectAgent", "agent_assistant", "-HareAIDataSharingAcknowledged", "YES", "-HareStubPagedThread", "60", "-HareStubSlowReply", "YES",
			"-XHold", hold, "-XPos", "YES", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size,
		]
		app.launch()
		defer { app.terminate() }
		for _ in 0..<300 where !lines().contains("STAGE partial") { Thread.sleep(forTimeInterval: 0.3) }
		for n in 0..<12 {
			let s = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); s.name = "\(size)-frame-\(n)"; s.lifetime = .keepAlways; add(s)
			Thread.sleep(forTimeInterval: 0.2)
		}
		for _ in 0..<100 where !lines().contains("END") { Thread.sleep(forTimeInterval: 0.3) }
		for line in lines() { print("PROOF \(size) \(hold) \(line)") }
		XCTAssertTrue(lines().contains("END"))
	}
	@MainActor func testPositions() { positions("L") }
	@MainActor func testHoldAnchor() { positions("L", hold: "anchor") }
	@MainActor func testHoldOffset() { positions("L", hold: "offset") }
	@MainActor func testHoldTargets() { positions("L", hold: "targets") }
	@MainActor func testHoldTargetsTop() { positions("L", hold: "targetsTop") }
	@MainActor func testHoldRow() { positions("L", hold: "row") }
	@MainActor func testHoldLazy() { positions("L", hold: "lazy") }
	@MainActor func testPositionsBig() { positions("AccessibilityXXXL") }
	@MainActor func testS0Default() { go("L") }
	@MainActor func testS0XL() { go("XL") }
	@MainActor func testS0XXL() { go("XXL") }
	@MainActor func testS1XXXL() { go("XXXL") }
	@MainActor func testS2A1() { go("AccessibilityM") }
	@MainActor func testS3A2() { go("AccessibilityL") }
	@MainActor func testS4A3() { go("AccessibilityXL") }
	@MainActor func testS5A4() { go("AccessibilityXXL") }
	@MainActor func testS6A5() { go("AccessibilityXXXL") }
}
