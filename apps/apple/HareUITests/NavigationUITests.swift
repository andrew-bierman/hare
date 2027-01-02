import XCTest

/// Signed-in navigation across AppTabView, HomeView, AgentsList, AccountView, and the org pages.
final class NavigationUITests: XCTestCase {
	@MainActor
	func testHomeOfANewOrgShowsOneEmptyStateAndItsAgents() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 10))
		XCTAssertTrue(app.staticTexts["No Runs Yet"].waitForExistence(timeout: 8), "An org with no runs should say so")
		for section in ["Running Now", "Recent Runs", "Top Agents", "Tools & MCP", "Triggers", "Tokens per Day"] {
			XCTAssertFalse(app.staticTexts[section].exists, "\(section) should be hidden without runs")
		}
		XCTAssertTrue(app.staticTexts["Assistant"].exists, "Home should list the sample agent")
		XCTAssertTrue(app.staticTexts["Notes"].exists, "Home should list the second sample agent")
		XCTAssertTrue(
			scrollUntilExists(elementLabeled("Balance and Today's Spend", in: app), in: app),
			"Home should link to Usage natively")
		XCTAssertTrue(
			scrollUntilExists(
				app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Your role in Personal is owner")).firstMatch,
				in: app),
			"Home should say which org this is and the member's role in it")

		elementLabeled("Balance and Today's Spend", in: app).tap()
		XCTAssertTrue(app.navigationBars["Usage"].waitForExistence(timeout: 8), "Tapping Spend should open native UsageView")
		app.navigationBars.buttons.element(boundBy: 0).tap()
		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 8))

		XCTAssertTrue(tabButton("Home", in: app).exists)
		XCTAssertTrue(tabButton("Agents", in: app).exists)
		XCTAssertTrue(tabButton("Account", in: app).exists)
	}

	@MainActor
	func testHomeLeadsWithActivityAndEndsWithSpend() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubActivity", "sample"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		XCTAssertTrue(app.staticTexts["Running Now"].waitForExistence(timeout: 10), "Home should lead with live runs")
		XCTAssertTrue(app.staticTexts["Chat · 3 tool calls"].exists, "A live run should show its trigger and tool calls")
		XCTAssertFalse(app.staticTexts["No Runs Yet"].exists)
		let spend = elementLabeled("Balance and Today's Spend", in: app)
		XCTAssertFalse(spend.exists && spend.isHittable, "Spend should not be on the first screen")

		// In screen order, so each scroll only goes down.
		let expected = [
			"Last 7 Days", "Recent Runs", "Failed · Webhook · 4.2 s · 1 tool failure", "Top Agents", "Tools & MCP", "linear",
			"Triggers", "Webhook · Off · 9 runs · 1 failed · Last delivery rejected", "Tokens per Day", "Agents", "Spend",
		]
		for text in expected {
			let element = app.staticTexts[text].firstMatch
			XCTAssertTrue(scrollUntilExists(element, in: app), "Home should show \(text), in order")
		}
	}

	@MainActor
	func testHomeRunRowOpensItsAgent() throws {
		let app = launchSignedInApp(
			extraArguments: ["-HareStubActivity", "sample", "-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		let run = app.staticTexts["Chat · 3 tool calls"]
		XCTAssertTrue(run.waitForExistence(timeout: 10))
		run.tap()
		XCTAssertTrue(app.navigationBars["Assistant"].waitForExistence(timeout: 10), "A run should open its agent's chat")
	}

	@MainActor
	func testHomeWithoutActivityStillListsAgents() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubActivity", "unsupported"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		XCTAssertTrue(
			app.buttons["activityRetry"].waitForExistence(timeout: 10), "A failed activity load should offer a retry")
		XCTAssertFalse(app.alerts.firstMatch.exists, "An older server should not raise an alert")
		XCTAssertTrue(app.staticTexts["Assistant"].exists, "The agents should still be listed")
		XCTAssertTrue(app.staticTexts["Notes"].exists)
	}

	@MainActor
	func testAgentsTabListsAndSearchesAgents() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		let search = revealSearchField("Search Agents", in: app)
		XCTAssertTrue(search.exists, "Agents tab should show its search field")
		XCTAssertTrue(app.staticTexts["Assistant"].exists, "Agents list should show Assistant")
		XCTAssertTrue(app.staticTexts["Notes"].exists, "Agents list should show Notes")

		search.tap()
		search.typeText("notes")
		XCTAssertTrue(app.staticTexts["Notes"].waitForExistence(timeout: 5), "Matching agent should stay visible")
		XCTAssertTrue(
			waitForDisappearance(of: app.staticTexts["Assistant"], timeout: 5),
			"Non-matching agent should be filtered out of the list")
	}

	@MainActor
	func testHomeAgentRowOpensChatAndBackNavigation() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 10))
		openAgentChat(named: "Notes", in: app)
		let composer = waitForMessageComposer(in: app)
		XCTAssertTrue(composer.exists, "Chat opened from Home should show the composer")

		let back = app.navigationBars["Notes"].buttons.element(boundBy: 0)
		XCTAssertTrue(back.exists, "Chat should have a back button to Home")
		back.tap()
		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 8), "Back should return to Home")
	}

	@MainActor
	func testAccountTabNavigatesOrgPagesAndSignsOut() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openTab("Account", in: app)
		XCTAssertTrue(
			labeledValueExists("Name", value: "Ada Lovelace", in: app, timeout: 8),
			"Account should show the user name")
		XCTAssertTrue(labeledValueExists("Email", value: "ada@example.com", in: app), "Account should show the user email")
		XCTAssertTrue(labeledValueExists("Your Role", value: "Owner", in: app), "Account should show the role in the selected org")

		let members = app.staticTexts["Members"]
		scrollToAndTap(members, in: app)
		XCTAssertTrue(app.navigationBars["Members"].waitForExistence(timeout: 8))
		XCTAssertTrue(
			app.staticTexts["Ada Lovelace"].waitForExistence(timeout: 5),
			"Members should list organization members")
		XCTAssertTrue(
			element("createInviteButton", in: app).exists, "Members should offer Create Invite Link")
		app.navigationBars["Members"].buttons.element(boundBy: 0).tap()
		XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 8))

		let usage = app.staticTexts["Usage"]
		scrollToAndTap(usage, in: app)
		XCTAssertTrue(app.navigationBars["Usage"].waitForExistence(timeout: 8))
		XCTAssertTrue(
			labeledValueExists("Balance", value: "$12.45", in: app, timeout: 5),
			"Usage should show the organization balance")
		let providerKeysHeader = app.staticTexts
			.matching(NSPredicate(format: "label CONTAINS[c] %@", "Provider Keys (BYOK)"))
			.firstMatch
		XCTAssertTrue(
			scrollUntilExists(providerKeysHeader, in: app),
			"Usage should show BYOK provider keys")
		app.navigationBars["Usage"].buttons.element(boundBy: 0).tap()
		XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 8))

		let signOut = app.buttons["Sign Out"]
		scrollToAndTap(signOut, in: app)

		XCTAssertTrue(
			app.buttons["Sign in with GitHub"].waitForExistence(timeout: 10),
			"Signing out should return RootView to the sign-in screen")
		XCTAssertTrue(app.staticTexts["Sign in to chat with your organization's agents."].exists)
		XCTAssertTrue(
			waitForDisappearance(of: app.tabBars.firstMatch, timeout: 5),
			"Signed-out RootView should no longer show the tab bar")
	}

	@MainActor
	func testSplitViewSidebarSelectsAgentAndHome() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		#if os(macOS)
			throw XCTSkip("Reads iOS navigation bars; SplitViewUITests covers the Mac sidebar.")
		#endif
		try skipUnlessRegularWidth(app)

		let header = app.descendants(matching: .any)
			.matching(NSPredicate(format: "label == %@", "Hare")).firstMatch
		XCTAssertTrue(header.waitForExistence(timeout: 10), "Split view sidebar should be titled Hare")
		for section in ["Home", "Agents", "Members", "Usage", "Account"] {
			XCTAssertTrue(
				sidebarItem(section, in: app, timeout: 5).exists,
				"Split view sidebar should list \(section)")
		}
		sidebarItem("Agents", in: app).tap()
		XCTAssertTrue(app.staticTexts["Assistant"].waitForExistence(timeout: 10))

		openAgentChat(named: "Assistant", in: app)
		XCTAssertTrue(waitForMessageComposer(in: app).exists, "Detail chat should show its composer")
		app.navigationBars["Assistant"].buttons.element(boundBy: 0).tap()
		XCTAssertTrue(app.navigationBars["Agents"].waitForExistence(timeout: 8))

		sidebarItem("Home", in: app).tap()
		XCTAssertTrue(app.staticTexts["Spend"].waitForExistence(timeout: 8), "Sidebar Home should show HomeView")
		XCTAssertTrue(elementLabeled("Balance and Today's Spend", in: app).exists)

		sidebarItem("Agents", in: app).tap()
		XCTAssertTrue(revealSearchField("Search Agents", in: app, timeout: 10).exists)
	}
}
