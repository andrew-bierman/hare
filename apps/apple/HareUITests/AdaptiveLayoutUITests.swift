import XCTest

/// Regular-width iOS (iPad/folded-out) layouts: readable-measure caps, the two-column Connected Apps grid and
/// the org pages must keep every section and action reachable. Compact iPhone behavior stays covered by the
/// other UI test files, which skip on regular width. These read iOS navigation bars, which a Mac doesn't
/// have; `SplitViewUITests` covers the Mac.
final class AdaptiveLayoutUITests: XCTestCase {
	private static let consented = ["-HareAIDataSharingAcknowledged", "YES"]

	@MainActor
	func testRegularWidthHomeKeepsEverySectionOfTheFeed() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubActivity", "sample"])
		defer { app.terminate() }
		try skipUnlessWideIOS(app)

		revealSidebar(in: app)
		sidebarItem("Home", in: app).tap()
		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 10))
		let firstRun = app.staticTexts["Running Now"].firstMatch
		XCTAssertTrue(firstRun.waitForExistence(timeout: 10), "Home should lead with live runs")
		let homeX = firstRun.frame.midX

		for text in ["Last 7 Days", "Recent Runs", "Spend"] {
			XCTAssertTrue(
				scrollColumnUntilExists(app.staticTexts[text].firstMatch, in: app, columnX: homeX),
				"Home on a wide display should still show \(text)")
		}
		XCTAssertTrue(
			scrollColumnUntilExists(elementLabeled("Balance and Today's Spend", in: app), in: app, columnX: homeX),
			"Home should keep its spend link on a wide display")
	}

	@MainActor
	func testRegularWidthOrgPagesKeepTheirNativeContent() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessWideIOS(app)

		revealSidebar(in: app)
		sidebarItem("Members", in: app).tap()
		XCTAssertTrue(
			app.navigationBars["Members"].waitForExistence(timeout: 8),
			"Members should open from the regular-width sidebar")
		XCTAssertTrue(app.staticTexts["Ada Lovelace"].waitForExistence(timeout: 5), "Members should list members")

		sidebarItem("Usage", in: app).tap()
		XCTAssertTrue(
			app.navigationBars["Usage"].waitForExistence(timeout: 8),
			"Usage should open from the regular-width sidebar")
		XCTAssertTrue(
			labeledValueExists("Balance", value: "$12.45", in: app, timeout: 5),
			"Usage should show balance")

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
		try skipUnlessWideIOS(app)

		sidebarItem("Agents", in: app).tap()
		openAgentChat(named: "Assistant", in: app)
		let more = app.navigationBars["Assistant"].buttons["chatMoreMenu"]
		XCTAssertTrue(more.waitForExistence(timeout: 8), "Chat should offer the More menu")
		more.tap()
		let needYou = app.buttons["3 Connected Apps Need You"]
		XCTAssertTrue(needYou.waitForExistence(timeout: 8), "The More menu should count the servers that need the member")
		needYou.tap()
		let connectedApps = app.navigationBars["MCP Apps"]
		XCTAssertTrue(connectedApps.waitForExistence(timeout: 10), "The toolbar button should open MCP Apps")

		let controls = app.buttons["mcpServer.github.controls"]
		XCTAssertTrue(controls.waitForExistence(timeout: 8), "A ready server should offer its controls")
		XCTAssertEqual(controls.label, "Controls github", "Each action should name its server for VoiceOver")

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
		try skipUnlessWideIOS(app)

		sidebarItem("Agents", in: app).tap()
		openAgentChat(named: "Assistant", in: app)
		let more = app.navigationBars["Assistant"].buttons["chatMoreMenu"]
		XCTAssertTrue(more.waitForExistence(timeout: 8), "Chat should offer the More menu in a wide layout")
		more.tap()
		let settingsButton = app.buttons["Settings"]
		XCTAssertTrue(settingsButton.waitForExistence(timeout: 8), "More menu should offer Settings in a wide layout")
		settingsButton.tap()
		XCTAssertTrue(
			app.navigationBars["Assistant Settings"].waitForExistence(timeout: 10),
			"Settings should open on a wide display")
		let general = app.segmentedControls.buttons["General"]
		XCTAssertTrue(general.waitForExistence(timeout: 10), "Settings should load their pages")
		let settingsX = general.frame.midX
		for section in ["Identity", "Instructions"] {
			XCTAssertTrue(
				scrollColumnUntilExists(
					app.staticTexts[section].firstMatch, in: app, columnX: settingsX, maxSwipes: 4),
				"\(section) should stay reachable on the first settings page")
		}
		let tools = app.segmentedControls.buttons["Tools"]
		var swipes = 0
		while !(tools.exists && tools.isHittable) && swipes < 4 {
			dragColumn(in: app, columnX: settingsX, from: 0.3, to: 0.7)
			swipes += 1
		}
		XCTAssertTrue(tools.exists && tools.isHittable, "Settings pages should stay reachable after scrolling")
		tools.tap()
		XCTAssertTrue(
			scrollColumnUntilExists(app.switches["Web search"], in: app, columnX: settingsX, maxSwipes: 4),
			"Settings controls should stay reachable on a wide display")
	}

	@MainActor
	func testRegularWidthUsesSingleSidebarWithoutNestedSplitView() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessWideIOS(app)

		sidebarItem("Home", in: app).tap()
		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 8))
		sidebarItem("Agents", in: app).tap()
		XCTAssertTrue(app.navigationBars["Agents"].waitForExistence(timeout: 8))
		sidebarItem("Agents", in: app).tap()
		openAgentChat(named: "Assistant", in: app)
		let back = app.navigationBars["Assistant"].buttons.element(boundBy: 0)
		XCTAssertTrue(
			back.waitForExistence(timeout: 5),
			"Regular width should push chat onto Agents' NavigationStack instead of nesting a second sidebar")
		back.tap()
		XCTAssertTrue(app.navigationBars["Agents"].waitForExistence(timeout: 8), "Back should return to Agents")
		XCTAssertTrue(sidebarItem("Home", in: app, timeout: 5).exists, "The single TabView sidebar should stay available")
	}
}

@MainActor
private func skipUnlessWideIOS(_ app: XCUIApplication) throws {
	#if os(macOS)
		throw XCTSkip("Reads iOS navigation bars; SplitViewUITests opens these pages on the Mac.")
	#else
		try skipUnlessRegularWidth(app)
	#endif
}
