import XCTest

/// Signed-in navigation across AppTabView, HomeView, AgentsList, AccountView, and the org pages.
final class NavigationUITests: XCTestCase {
	@MainActor
	func testSignedInHomeDashboardShowsOrgAndAgents() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 10))
		XCTAssertTrue(app.staticTexts["Organization"].exists, "Home should show the organization section")
		XCTAssertTrue(labeledValueExists("Organization", value: "Personal", in: app), "Home should show the selected org name")
		XCTAssertTrue(app.staticTexts["Your Role"].exists)
		XCTAssertTrue(labeledValueExists("Your Role", value: "Owner", in: app), "Home should show the role in the selected org")
		XCTAssertTrue(app.staticTexts["Spend"].exists, "Home should show the Spend section")
		XCTAssertTrue(
			elementLabeled("Balance and Today's Spend", in: app).exists,
			"Home should link to Usage on the web")
		XCTAssertTrue(app.staticTexts["Assistant"].exists, "Home should list the sample agent")
		XCTAssertTrue(app.staticTexts["Notes"].exists, "Home should list the second sample agent")

		XCTAssertTrue(tabButton("Home", in: app).exists)
		XCTAssertTrue(tabButton("Agents", in: app).exists)
		XCTAssertTrue(tabButton("Account", in: app).exists)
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
			app.staticTexts["Invite people and change roles on the web for now."].exists,
			"Members should explain it opens on the web")
		XCTAssertTrue(
			elementLabeled("Open on the Web", in: app).exists, "Members should link to the web")
		app.navigationBars["Members"].buttons.element(boundBy: 0).tap()
		XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 8))

		let usage = app.staticTexts["Usage"]
		scrollToAndTap(usage, in: app)
		XCTAssertTrue(app.navigationBars["Usage"].waitForExistence(timeout: 8))
		XCTAssertTrue(
			app.staticTexts["Balance, spend, caps and your own provider keys are on the web for now."].exists,
			"Usage should explain that spend and provider keys (BYOK) are on the web")
		XCTAssertTrue(
			elementLabeled("Open on the Web", in: app).exists, "Usage should link to the web")
		app.navigationBars["Usage"].buttons.element(boundBy: 0).tap()
		XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 8))

		let signOut = app.buttons["Sign Out"]
		scrollToAndTap(signOut, in: app)

		XCTAssertTrue(
			app.buttons["Sign In with GitHub"].waitForExistence(timeout: 10),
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
		try skipUnlessRegularWidth(app)

		XCTAssertTrue(app.staticTexts["Hare"].waitForExistence(timeout: 10), "Split view sidebar should be titled Hare")
		for section in ["Home", "Agents", "Members", "Usage", "Account"] {
			XCTAssertTrue(
				app.staticTexts[section].firstMatch.waitForExistence(timeout: 5),
				"Split view sidebar should list \(section)")
		}
		XCTAssertTrue(revealSearchField("Search Agents", in: app, timeout: 10).exists)
		XCTAssertTrue(app.staticTexts["Assistant"].waitForExistence(timeout: 10))

		app.staticTexts["Assistant"].firstMatch.tap()
		XCTAssertTrue(app.navigationBars["Assistant"].waitForExistence(timeout: 10), "Detail should open the chat")
		XCTAssertTrue(waitForMessageComposer(in: app).exists, "Detail chat should show its composer")

		app.staticTexts["Home"].firstMatch.tap()
		XCTAssertTrue(app.staticTexts["Spend"].waitForExistence(timeout: 8), "Sidebar Home should show HomeView")
		XCTAssertTrue(elementLabeled("Balance and Today's Spend", in: app).exists)
	}
}
