import XCTest

/// Regular-width (iPad/Mac/folded-out) layouts: readable-measure caps, the two-column Connected Apps grid and
/// the org pages must keep every section and action reachable. Compact iPhone behavior stays covered by the
/// other UI test files, which skip on regular width.
final class AdaptiveLayoutUITests: XCTestCase {
	private static let consented = ["-HareAIDataSharingAcknowledged", "YES"]

	@MainActor
	func testRegularWidthHomeKeepsEverySectionOfTheFeed() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubActivity", "sample"])
		defer { app.terminate() }
		try skipUnlessRegularWidth(app)

		sidebarItem("Home", in: app).tap()
		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 10))
		XCTAssertTrue(app.staticTexts["Running Now"].waitForExistence(timeout: 10), "Home should lead with live runs")

		for text in ["Last 7 Days", "Recent Runs", "Spend"] {
			XCTAssertTrue(
				app.staticTexts[text].firstMatch.waitForExistence(timeout: 8),
				"Home on a wide display should still show \(text)")
		}
		XCTAssertTrue(
			elementLabeled("Balance and Today's Spend", in: app).exists,
			"Home should keep its spend link on a wide display")
	}

	@MainActor
	func testRegularWidthOrgPagesKeepTheirContentAndWebLink() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessRegularWidth(app)

		for (page, description) in [
			("Members", "Invite people and change roles on the web for now."),
			("Usage", "Balance, spend, caps and your own provider keys are on the web for now."),
		] {
			sidebarItem(page, in: app).tap()
			XCTAssertTrue(
				app.navigationBars[page].waitForExistence(timeout: 8),
				"\(page) should open from the regular-width sidebar")
			XCTAssertTrue(app.staticTexts[description].waitForExistence(timeout: 5), "\(page) should explain itself")
			XCTAssertTrue(elementLabeled("Open on the Web", in: app).exists, "\(page) should offer its web link")
		}

		sidebarItem("Account", in: app).tap()
		XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 8))
		XCTAssertTrue(
			labeledValueExists("Name", value: "Ada Lovelace", in: app, timeout: 8),
			"Account should keep its form fields on a wide display")
	}

	@MainActor
	func testRegularWidthConnectedAppsShowsEveryStateAndAction() throws {
		let app = launchSignedInApp(extraArguments: Self.consented + ["-HareStubMcpServers", "YES"])
		defer { app.terminate() }
		try skipUnlessRegularWidth(app)

		openAgentChat(named: "Assistant", in: app)
		let needYou = app.navigationBars["Assistant"].buttons["3 Connected Apps Need You"]
		XCTAssertTrue(needYou.waitForExistence(timeout: 8), "The toolbar should count the servers that need the member")
		needYou.tap()
		let connectedApps = app.navigationBars["Connected Apps"]
		XCTAssertTrue(connectedApps.waitForExistence(timeout: 10), "The toolbar button should open Connected Apps")

		let restart = app.buttons["mcpServer.github.restart"]
		XCTAssertTrue(restart.waitForExistence(timeout: 8), "A ready server should offer Restart")
		XCTAssertEqual(restart.label, "Restart github", "Each action should name its server for VoiceOver")

		let connect = app.buttons["mcpServer.linear.connect"]
		XCTAssertTrue(connect.exists && connect.isEnabled, "A server awaiting sign-in should offer Connect")
		XCTAssertEqual(
			element("mcpServer.linear.state", in: app).label, "Needs sign-in. Its tools stay hidden until you connect.")
		XCTAssertEqual(element("mcpServer.legacy.state", in: app).label, "Refused: Use https.")
		XCTAssertTrue(app.buttons["mcpServer.sentry.retry"].exists, "A failed server should keep its Retry")
		XCTAssertFalse(app.buttons["mcpServer.legacy.retry"].exists, "A refused server can't be retried")

		connectedApps.buttons["Done"].tap()
		XCTAssertTrue(waitForDisappearance(of: connectedApps), "Done should return to the chat")
		XCTAssertTrue(waitForMessageComposer(in: app).exists)
	}

	@MainActor
	func testRegularWidthAgentSettingsKeepTheirPagesAndControls() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessRegularWidth(app)

		openAgentChat(named: "Assistant", in: app)
		let settingsButton = app.navigationBars["Assistant"].buttons["Settings"]
		XCTAssertTrue(settingsButton.waitForExistence(timeout: 8), "Chat should offer Settings in a wide layout")
		settingsButton.tap()
		XCTAssertTrue(
			app.navigationBars["Assistant Settings"].waitForExistence(timeout: 10),
			"Settings should open on a wide display")
		XCTAssertTrue(
			app.segmentedControls.buttons["General"].waitForExistence(timeout: 10),
			"Settings should load their pages")
		for section in ["Identity", "Instructions"] {
			XCTAssertTrue(
				app.staticTexts[section].firstMatch.exists, "\(section) should stay on the first settings page")
		}
		app.segmentedControls.buttons["Tools"].tap()
		XCTAssertTrue(
			app.switches["Web search"].waitForExistence(timeout: 8),
			"Settings controls should stay reachable on a wide display")
	}
}
