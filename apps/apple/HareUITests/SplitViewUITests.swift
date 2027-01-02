import XCTest

/// iPad and Mac at regular width. A Mac shows the list, the chat and an inspector side by side; an iPad
/// pushes the chat from the list and opens settings in a sheet.
final class SplitViewUITests: XCTestCase {
	private static let consented = ["-HareAIDataSharingAcknowledged", "YES"]

	@MainActor
	func testSplitViewSidebarSelectsAgentAndHome() throws {
		#if os(iOS)
			throw XCTSkip("Mac sidebar; NavigationUITests covers the iPad's.")
		#endif
		let app = try launchSplitView(extraArguments: Self.consented)
		defer { app.terminate() }

		// On the Mac, Account is in the Settings window.
		let sections = ["Home", "Agents", "Members", "Usage"]
		for section in sections {
			XCTAssertTrue(
				sidebarItem(section, in: app, timeout: 5).exists,
				"Split view sidebar should list \(section)")
		}
		XCTAssertTrue(revealSearchField("Search Agents", in: app, timeout: 10).exists)
		openAgentBesideList(named: "Assistant", in: app)
		XCTAssertTrue(waitForMessageComposer(in: app).exists, "Detail chat should show its composer")

		revealSidebar(in: app)
		select(sidebarItem("Home", in: app))
		XCTAssertTrue(
			elementLabeled("Balance and Today's Spend", in: app).waitForExistence(timeout: 10),
			"Sidebar Home should show HomeView")
	}

	@MainActor
	func testHomeShowsTheActivityFeed() throws {
		#if os(iOS)
			throw XCTSkip("Mac feed; AdaptiveLayoutUITests covers the iPad's.")
		#else
			let app = try launchSplitView(extraArguments: Self.consented + ["-HareStubActivity", "sample"])
			defer { app.terminate() }

			select(sidebarItem("Home", in: app))
			for text in ["Running Now", "Last 7 Days", "Recent Runs", "Balance and Today's Spend"] {
				XCTAssertTrue(
					scrollListColumnUntilExists(app.descendants(matching: .any)[text].firstMatch, in: app),
					"Home should show \(text)")
			}
		#endif
	}

	@MainActor
	func testAccountOpensInTheSettingsWindow() throws {
		#if os(iOS)
			throw XCTSkip("Mac Settings window; an iPad lists Account in its sidebar.")
		#else
			let app = try launchSplitView(extraArguments: [])
			defer { app.terminate() }

			app.typeKey(",", modifierFlags: .command)
			XCTAssertTrue(
				app.descendants(matching: .any)["ada@example.com"].firstMatch.waitForExistence(timeout: 8),
				"Settings should show the signed-in account")
			XCTAssertTrue(element("orgPicker", in: app).exists, "Settings should offer the organization")
		#endif
	}

	@MainActor
	func testConsentSheetShowsItsButtonsOnAMac() throws {
		#if os(iOS)
			throw XCTSkip("Mac sheet; ChatAgentUITests covers the iPhone's.")
		#else
			let app = launchSignedInApp(extraArguments: [
				"-HareAIDataSharingAcknowledged", "NO", "-HareSelectAgent", "agent_assistant",
			])
			defer { app.terminate() }

			let agree = app.buttons["Agree and Continue"].firstMatch
			XCTAssertTrue(agree.waitForExistence(timeout: 20), "The first chat should ask for consent")
			attachScreenshot("mac-consent", of: app, in: self)
			let sheet = app.sheets.firstMatch.frame
			for title in ["Agree and Continue", "Not Now"] {
				let button = app.buttons[title].firstMatch
				XCTAssertTrue(
					button.exists && sheet.contains(button.frame), "\(title) should be visible without scrolling")
			}
			// The launch argument keeps the answer at "no", so only check that the sheet lets go of the window.
			select(app.buttons["Not Now"].firstMatch)
			XCTAssertTrue(waitForDisappearance(of: agree), "Not Now should close the sheet")
			select(sidebarItem("Members", in: app))
			XCTAssertTrue(
				app.descendants(matching: .any)["Ada Lovelace"].firstMatch.waitForExistence(timeout: 8),
				"The sidebar should work after the sheet closes")
		#endif
	}

	@MainActor
	func testSidebarOpensMembersAndUsage() throws {
		let app = try launchSplitView(extraArguments: Self.consented)
		defer { app.terminate() }

		// Looked up by name: a Mac has numeric values, and XCTest hangs when a CONTAINS predicate meets one.
		select(sidebarItem("Members", in: app))
		XCTAssertTrue(
			app.descendants(matching: .any)["Ada Lovelace"].firstMatch.waitForExistence(timeout: 8),
			"Members should list members")

		revealSidebar(in: app)
		select(sidebarItem("Usage", in: app))
		// An iPad reads a labelled row as one element, so the value is only part of its label.
		#if os(macOS)
			let balance = app.descendants(matching: .any)["$12.45"].firstMatch.waitForExistence(timeout: 8)
		#else
			let balance = labeledValueExists("Balance", value: "$12.45", in: app, timeout: 8)
		#endif
		XCTAssertTrue(balance, "Usage should show the balance")
	}

	@MainActor
	func testConnectedAppsOpenFromTheChat() throws {
		let app = try launchSplitView(extraArguments: Self.consented + ["-HareStubMcpServers", "YES"])
		defer { app.terminate() }

		openAgentBesideList(named: "Assistant", in: app)
		select(chatMoreItem("3 Connected Apps Need You", in: app))
		// A ready server's controls are a menu, which a Mac does not expose as a button.
		XCTAssertTrue(
			app.descendants(matching: .any)["mcpServer.github.restart"].firstMatch.waitForExistence(timeout: 10),
			"A ready server should offer its controls")
		XCTAssertTrue(app.buttons["mcpServer.linear.connect"].exists, "A server awaiting sign-in should offer Connect")
	}

	@MainActor
	func testChatAnswersBesideTheAgentList() throws {
		let app = try launchSplitView(extraArguments: Self.consented)
		defer { app.terminate() }

		openAgentBesideList(named: "Assistant", in: app)
		let send = app.buttons["Send"]
		XCTAssertTrue(send.waitForExistence(timeout: 8), "Chat should show Send")
		let composer = waitForMessageComposer(in: app)
		XCTAssertFalse(send.isEnabled, "Send should be disabled while the draft is empty")
		focusAndType("Hello stub", into: composer, in: app)
		XCTAssertTrue(waitForEnabled(send), "Send should enable once there is a message")
		select(send)

		// Looked up by name: a Mac has numeric values, and XCTest hangs when a CONTAINS predicate meets one.
		let reply = app.descendants(matching: .any)["Hello from the stub agent."].firstMatch
		XCTAssertTrue(
			reply.waitForExistence(timeout: 10), "The reply should arrive in the thread\n\(app.debugDescription)")
		#if os(macOS)
			XCTAssertTrue(agentRow("Notes", in: app).exists, "The agent list should stay beside the chat")
		#else
			// A drag on a short thread, then a second send, must not leave the thread blank.
			reply.swipeDown()
			select(composer)
			composer.typeText("Hello again")
			XCTAssertTrue(waitForEnabled(send), "Send should enable for a second message")
			select(send)
			XCTAssertTrue(
				app.staticTexts["Hello again"].firstMatch.waitForExistence(timeout: 10),
				"The second message should stay on screen\n\(app.debugDescription)")
			attachScreenshot("send-ipad", of: app, in: self)
		#endif
	}

	@MainActor
	func testAgentSettingsSaveBesideTheChat() throws {
		let app = try launchSplitView(extraArguments: Self.consented)
		defer { app.terminate() }

		openAgentBesideList(named: "Assistant", in: app)
		select(chatMoreItem("Settings", in: app))
		let tools = settingsPage("Tools", in: app)
		XCTAssertTrue(tools.waitForExistence(timeout: 10), "Settings should load their pages")
		let save = app.buttons["Save"].firstMatch
		XCTAssertTrue(save.waitForExistence(timeout: 5), "An owner should be offered Save")
		XCTAssertFalse(save.isEnabled, "Save should wait for an edit")
		#if os(macOS)
			// Typed into rather than asked whether it is hittable, which a Mac denies a plain text field.
			let composer = waitForMessageComposer(in: app)
			composer.click()
			composer.typeText("Still here")
			XCTAssertTrue(waitForEnabled(app.buttons["Send"]), "The chat should stay usable beside its settings")
			// Drafts outlive the launch, so leave none for the next test.
			composer.typeKey("a", modifierFlags: .command)
			composer.typeKey(.delete, modifierFlags: [])
		#endif

		select(tools)
		let webSearch = switchLabeled("Web search", in: app)
		XCTAssertTrue(webSearch.waitForExistence(timeout: 8), "The Tools page should show Web search")
		#if os(macOS)
			webSearch.click()
		#else
			flipSwitch(webSearch)
		#endif
		XCTAssertTrue(waitForEnabled(save), "An edit should enable Save")
		select(save)
		XCTAssertTrue(waitForDisabled(save, timeout: 10), "Save should start")
		// Done is off while the save runs, and Save comes back on if it fails.
		XCTAssertTrue(waitForEnabled(app.buttons["Done"].firstMatch, timeout: 10), "Save should finish")
		XCTAssertFalse(save.isEnabled, "A saved edit should leave nothing to save")
		XCTAssertFalse(app.staticTexts["Couldn't Save Settings"].exists, "Save should succeed")

		select(app.buttons["Done"].firstMatch)
		XCTAssertTrue(waitForDisappearance(of: save), "Done should close the settings")
	}
}

/// Launches on the sample data at regular width, or skips on an iPhone.
@MainActor
private func launchSplitView(extraArguments: [String] = []) throws -> XCUIApplication {
	let app = launchSignedInApp(extraArguments: extraArguments)
	do {
		try skipUnlessRegularWidth(app)
	} catch {
		app.terminate()
		throw error
	}
	revealSidebar(in: app)
	return app
}

@MainActor
private func openAgentBesideList(
	named name: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
) {
	#if os(macOS)
		let row = agentRow(name, in: app)
		XCTAssertTrue(row.waitForExistence(timeout: 10), "\(name) should be listed", file: file, line: line)
		select(row)
		// A Mac window keeps the list's title, so the empty thread says whose chat this is.
		let opened = app.staticTexts["Say hi to \(name)"]
		XCTAssertTrue(opened.waitForExistence(timeout: 10), "\(name)'s chat should open", file: file, line: line)
	#else
		select(sidebarItem("Agents", in: app))
		openAgentChat(named: name, in: app, file: file, line: line)
	#endif
}

#if os(macOS)
	/// Scrolls the list column until `element` exists: a Mac can't swipe, and may not build rows out of view.
	@MainActor
	private func scrollListColumnUntilExists(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
		if element.waitForExistence(timeout: 10) { return true }
		let column = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.33, dy: 0.5))
		for _ in 0..<8 {
			column.scroll(byDeltaX: 0, deltaY: -200)
			if element.waitForExistence(timeout: 1) { return true }
		}
		return false
	}
#endif

/// One page of the settings' segmented picker, which macOS exposes as radio buttons.
@MainActor
private func settingsPage(_ title: String, in app: XCUIApplication) -> XCUIElement {
	#if os(macOS)
		app.radioButtons[title]
	#else
		app.segmentedControls.buttons[title]
	#endif
}

@MainActor
private func switchLabeled(_ label: String, in app: XCUIApplication) -> XCUIElement {
	let toggle = app.switches[label]
	#if os(macOS)
		// A Mac form exposes the label as text beside an unnamed switch, so take the switch on the same line.
		let text = app.staticTexts[label].firstMatch
		if text.waitForExistence(timeout: 8) {
			let line = text.frame
			return app.switches.allElementsBoundByIndex.first { abs($0.frame.midY - line.midY) < line.height } ?? toggle
		}
	#endif
	return toggle
}
