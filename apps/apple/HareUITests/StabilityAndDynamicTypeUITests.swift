import XCTest

/// Stability and accessibility Dynamic Type regression tests covering sheet presentation,
/// agent switching, composer send cycles, and accessibility text sizes.
final class StabilityAndDynamicTypeUITests: XCTestCase {
	private static let consented = ["-HareAIDataSharingAcknowledged", "YES"]

	@MainActor
	func testOpenAndCloseSheetsStability() throws {
		let app = launchSignedInApp(extraArguments: Self.consented + ["-HareStubMcpServers", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		// Open and close AgentSettingsView sheet cleanly.
		let settingsButton = app.buttons["Settings"].firstMatch
		XCTAssertTrue(settingsButton.waitForExistence(timeout: 8))
		select(settingsButton)
		let settingsTitle = app.navigationBars["Assistant"].firstMatch
		XCTAssertTrue(settingsTitle.waitForExistence(timeout: 8))
		let doneButton = app.buttons["Done"].firstMatch
		XCTAssertTrue(doneButton.waitForExistence(timeout: 5))
		select(doneButton)

		// Open and close MCP Apps sheet cleanly, then verify composer remains interactive.
		let needYou = app.buttons["3 Connected Apps Need You"].firstMatch
		XCTAssertTrue(needYou.waitForExistence(timeout: 8))
		select(needYou)
		let mcpApps = app.navigationBars["MCP Apps"]
		XCTAssertTrue(mcpApps.waitForExistence(timeout: 8))
		select(mcpApps.buttons["Done"])
		XCTAssertTrue(waitForDisappearance(of: mcpApps, timeout: 8))
		XCTAssertTrue(waitForMessageComposer(in: app).exists)
	}

	@MainActor
	func testSwitchAgentsPreservesThreadStability() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		XCTAssertTrue(waitForMessageComposer(in: app).exists)

		let backToAgents = app.navigationBars.buttons.element(boundBy: 0)
		XCTAssertTrue(backToAgents.waitForExistence(timeout: 5))
		select(backToAgents)

		openAgentChat(named: "Notes", in: app)
		XCTAssertTrue(waitForMessageComposer(in: app).exists)
	}

	@MainActor
	func testSendMessageAndComposerStability() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		let composer = waitForMessageComposer(in: app)
		XCTAssertTrue(composer.exists)
		let send = app.buttons["Send"]
		XCTAssertTrue(send.waitForExistence(timeout: 5))
		XCTAssertFalse(send.isEnabled)

		focusAndType("Stability check", into: composer, in: app)
		XCTAssertTrue(waitForEnabled(send, timeout: 8))
		XCTAssertTrue(tapSendUntilDisabled(send, in: app), "Send should disable after the draft is sent")

		let reply = app.descendants(matching: .any)
			.matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Hello from the", "Hello from the"))
			.firstMatch
		revealThreadMessages(in: app)
		XCTAssertTrue(reply.waitForExistence(timeout: 8), "Stub reply should appear after sending")
	}

	#if os(iOS)
	@MainActor
	func testAccessibilityDynamicTypeSizesKeepKeyViewsHittable() throws {
		let app = launchSignedInApp(
			extraArguments: Self.consented + [
				"-UIPreferredContentSizeCategoryName",
				"UICTContentSizeCategoryAccessibilityExtraLarge",
			]
		)
		defer { app.terminate() }

		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)

		let composer = waitForMessageComposer(in: app)
		XCTAssertTrue(composer.exists, "Composer should remain present at Accessibility Extra Large")
		XCTAssertGreaterThan(composer.frame.width, 0)
		XCTAssertGreaterThan(composer.frame.height, 0)
		XCTAssertTrue(composer.isHittable, "Composer should remain hittable at Accessibility Extra Large")

		let send = app.buttons["Send"]
		XCTAssertTrue(send.waitForExistence(timeout: 5))
		XCTAssertGreaterThan(send.frame.width, 0)
		XCTAssertGreaterThan(send.frame.height, 0)
	}

	@MainActor
	func testAccessibilityDynamicTypeSizesKeepHomeAndAgentsHittable() throws {
		let app = launchSignedInApp(
			extraArguments: Self.consented + [
				"-UIPreferredContentSizeCategoryName",
				"UICTContentSizeCategoryAccessibilityExtraLarge",
			]
		)
		defer { app.terminate() }

		let assistant = app.buttons["Assistant"].firstMatch
		XCTAssertTrue(assistant.waitForExistence(timeout: 8), "Home agent row should remain visible at Accessibility Extra Large")
		XCTAssertGreaterThan(assistant.frame.height, 0)

		openAgentsTab(in: app)
		let agentsTitle = app.navigationBars["Agents"].firstMatch
		XCTAssertTrue(agentsTitle.waitForExistence(timeout: 8), "Agents tab should remain reachable at Accessibility Extra Large")
		XCTAssertTrue(app.buttons["Assistant"].firstMatch.waitForExistence(timeout: 8))
	}
	#endif
}
