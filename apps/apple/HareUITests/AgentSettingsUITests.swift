import XCTest

/// The agent settings sheet: unsaved edits, read-only access, the MCP servers editor, connected apps and memory.
final class AgentSettingsUITests: XCTestCase {
	private static let consented = ["-HareAIDataSharingAcknowledged", "YES"]

	@MainActor
	func testDoneAsksBeforeDiscardingUnsavedChanges() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		let settings = app.navigationBars["Assistant Settings"]
		app.segmentedControls.buttons["Tools"].tap()
		let webSearch = app.switches["Web search"]
		XCTAssertTrue(webSearch.waitForExistence(timeout: 8))
		flipSwitch(webSearch)
		XCTAssertTrue(waitForEnabled(settings.buttons["Save"]), "An edit should enable Save")

		settings.buttons["Done"].tap()
		let alert = app.alerts["Discard Changes?"]
		XCTAssertTrue(alert.waitForExistence(timeout: 5), "Done should ask before dropping unsaved changes")
		alert.buttons["Keep Editing"].tap()
		XCTAssertTrue(waitForDisappearance(of: alert))
		XCTAssertTrue(settings.exists, "Keep Editing should leave settings open")
		XCTAssertTrue(settings.buttons["Save"].isEnabled, "Keep Editing should keep the edit")

		settings.buttons["Done"].tap()
		XCTAssertTrue(alert.waitForExistence(timeout: 5))
		alert.buttons["Discard Changes"].tap()
		XCTAssertTrue(waitForDisappearance(of: settings), "Discarding should close settings")
	}

	@MainActor
	func testEssentialsComeFirstAndAdvancedSettingsStayReachable() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		for section in ["Identity", "Instructions"] {
			XCTAssertTrue(app.staticTexts[section].firstMatch.exists, "\(section) should be on the first page")
		}
		let affinity = app.switches["Session affinity"]
		XCTAssertFalse(affinity.exists, "Advanced settings should start closed")

		scrollToAndTap(element("settings.disclosure.Timeout and Caching", in: app), in: app)
		XCTAssertTrue(scrollUntilExists(affinity, in: app, maxSwipes: 3), "Opening the group should show its settings")
		if !affinity.isHittable { app.swipeUp() }
		flipSwitch(affinity)
		XCTAssertTrue(
			scrollUntilExists(element("settings.disclosure.Sampling", in: app), in: app, maxSwipes: 2),
			"Sampling should be offered on the same page")
		let save = app.navigationBars["Assistant Settings"].buttons["Save"]
		XCTAssertTrue(waitForEnabled(save), "Editing an advanced setting should enable Save")
		save.tap()
		XCTAssertTrue(waitForDisabled(save, timeout: 10), "Save should finish")
	}

	@MainActor
	func testMcpServerCanBeAddedAndSaved() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		let save = app.navigationBars["Assistant Settings"].buttons["Save"]
		app.segmentedControls.buttons["MCP"].tap()
		XCTAssertTrue(app.staticTexts["None"].waitForExistence(timeout: 8), "An empty server list should say None")

		scrollToAndTap(app.buttons["Add Server"], in: app)
		let name = element("settings.mcp.servers.0.name", in: app)
		let url = element("settings.mcp.servers.0.url", in: app)
		XCTAssertTrue(name.waitForExistence(timeout: 5), "Add Server should add a row with a name field")
		XCTAssertTrue(url.exists, "The new row should have a URL field")
		XCTAssertFalse(app.staticTexts["None"].exists, "None should go once there is a server")

		focusAndType("docs", into: name, in: app)
		focusAndType("https://mcp.example.com/docs", into: url, in: app)
		XCTAssertEqual(name.value as? String, "docs", "The name should be kept exactly as typed")
		XCTAssertEqual(url.value as? String, "https://mcp.example.com/docs", "The URL should be kept exactly as typed")

		XCTAssertTrue(waitForEnabled(save), "Adding a server should enable Save")
		save.tap()
		XCTAssertTrue(waitForDisabled(save, timeout: 10), "Save should finish")
		XCTAssertTrue(name.waitForExistence(timeout: 8), "The saved server should still be listed")
		XCTAssertEqual(name.value as? String, "docs")
	}

	@MainActor
	func testVoiceModelCanBePickedOrTypedIn() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		app.segmentedControls.buttons["Voice"].tap()
		let custom = app.buttons["settings.voice.tts.model.custom"]
		XCTAssertTrue(custom.waitForExistence(timeout: 8), "The voice model should also take a typed ID")
		XCTAssertTrue(app.buttons["settings.voice.stt.model.custom"].exists, "So should speech to text")

		custom.tap()
		let alert = app.alerts["Custom Model"]
		XCTAssertTrue(alert.waitForExistence(timeout: 5))
		alert.textFields.firstMatch.typeText("groq/playai-tts")
		alert.buttons["Use"].tap()
		XCTAssertTrue(waitForDisappearance(of: alert))
		XCTAssertTrue(
			app.textFields["settings.voice.tts.speaker"].waitForExistence(timeout: 5),
			"Only the provider knows a custom model's voices, so the speaker should be typed")
		XCTAssertTrue(waitForEnabled(app.navigationBars["Assistant Settings"].buttons["Save"]))
	}

	@MainActor
	func testConnectedAppsShowEachStateAndItsAction() throws {
		let app = launchSignedInApp(extraArguments: Self.consented + ["-HareStubMcpServers", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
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
		XCTAssertTrue(controls.exists, "A ready server should offer its controls")
		XCTAssertEqual(controls.label, "Controls github", "Each action should name its server for VoiceOver")

		let connect = app.buttons["mcpServer.linear.connect"]
		XCTAssertTrue(connect.exists && connect.isEnabled, "A server awaiting sign-in should offer Connect")
		XCTAssertEqual(
			element("mcpServer.linear.state", in: app).label, "Needs sign-in. Its tools stay hidden until you connect.")

		XCTAssertEqual(element("mcpServer.legacy.state", in: app).label, "Refused: Use https.")
		XCTAssertFalse(app.buttons["mcpServer.legacy.retry"].exists, "A refused server can't be retried")
		XCTAssertFalse(app.buttons["mcpServer.legacy.connect"].exists, "A refused server can't be connected")

		connectedApps.buttons["Done"].tap()
		XCTAssertTrue(waitForDisappearance(of: connectedApps), "Done should return to the chat")
		XCTAssertTrue(waitForMessageComposer(in: app).exists)
	}

	@MainActor
	func testConnectedAppRetryRecoversAndFailuresAreShown() throws {
		let app = launchSignedInApp(extraArguments: Self.consented + ["-HareStubMcpServers", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		assertNoConnectedAppsBanner(in: app)
		app.navigationBars["Assistant Settings"].buttons["More"].tap()
		menuItemLabeled("MCP Apps", in: app).tap()
		XCTAssertTrue(app.navigationBars["MCP Apps"].waitForExistence(timeout: 8))
		let controls = app.buttons["mcpServer.github.controls"]
		XCTAssertTrue(controls.waitForExistence(timeout: 8))
		controls.tap()
		menuItemLabeled("Reconnect", in: app).tap()
		let error = element("mcpConnectError", in: app)
		XCTAssertTrue(error.waitForExistence(timeout: 8), "A failed restart should say so")

		let retry = app.buttons["mcpServer.sentry.retry"]
		XCTAssertTrue(waitForEnabled(retry), "Retry should be available once the restart has ended")
		retry.tap()
		XCTAssertTrue(
			app.buttons["mcpServer.sentry.restart"].waitForExistence(timeout: 8),
			"A successful retry should show the server as connected")
		XCTAssertTrue(waitForDisappearance(of: retry))
		XCTAssertTrue(waitForDisappearance(of: error), "A success should clear the earlier failure")
	}

	@MainActor
	func testMcpCatalogOpensFromSettings() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		let more = app.navigationBars["Assistant Settings"].buttons["More"]
		XCTAssertTrue(more.waitForExistence(timeout: 8), "Settings should have a More menu")
		more.tap()
		menuItemLabeled("Browse MCP Catalog", in: app, timeout: 8).tap()
		XCTAssertTrue(
			app.navigationBars["MCP Catalog"].waitForExistence(timeout: 8),
			"The catalog should open from settings")
	}

	@MainActor
	func testMemorySavesFromChatSettings() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		openMemory(fromSettingsOf: "Assistant", in: app)
		let save = app.navigationBars["Your Memory"].buttons["Save"]
		let editor = element("memoryEditor", in: app)
		XCTAssertTrue(editor.waitForExistence(timeout: 8), "Memory should load from the agent")
		XCTAssertFalse(save.isEnabled, "Save should wait for an edit")

		focusAndType("Prefers metric units", into: editor, in: app)
		XCTAssertTrue(waitForEnabled(save), "Editing memory should enable Save")
		save.tap()
		XCTAssertTrue(waitForDisabled(save), "Save should disable again once memory is stored")
	}

	@MainActor
	func testMemberSeesSettingsReadOnly() throws {
		let app = launchSignedInApp(extraArguments: Self.consented)
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openTab("Account", in: app)
		let picker = element("orgPicker", in: app)
		XCTAssertTrue(picker.waitForExistence(timeout: 8), "Account should offer the organization picker")
		picker.tap()
		let team = menuItemLabeled("Team", in: app)
		XCTAssertTrue(team.exists, "The picker should list the other organization")
		team.tap()
		XCTAssertTrue(
			labeledValueExists("Your Role", value: "Member", in: app, timeout: 8),
			"Switching organization should show the role there")

		tabButton("Agents", in: app).tap()
		openAgentSettings(for: "Support", in: app)
		XCTAssertFalse(
			app.navigationBars["Support Settings"].buttons["Save"].exists, "A member should not be offered Save")
		app.segmentedControls.buttons["Tools"].tap()
		let webSearch = app.switches["Web search"]
		XCTAssertTrue(webSearch.waitForExistence(timeout: 8), "A member should still see the settings")
		XCTAssertFalse(webSearch.isEnabled, "A member should not be able to change them")
		app.segmentedControls.buttons["MCP"].tap()
		XCTAssertTrue(app.staticTexts["None"].waitForExistence(timeout: 8))
		XCTAssertFalse(app.buttons["Add Server"].exists, "A member should not be offered Add Server")
	}
}
