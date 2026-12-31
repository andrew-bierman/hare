import XCTest

#if os(iOS)
/// Deleting an agent, from its row in the list and from the settings inside its chat.
final class DeleteAgentUITests: XCTestCase {
	@MainActor
	func testDeleteFromTheListRemovesOnlyThatAgent() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		openAgentsTab(in: app)
		let row = agentRow("Notes", in: app)
		XCTAssertTrue(row.waitForExistence(timeout: 8))
		row.press(forDuration: 1.2)
		let delete = menuItemLabeled("Delete agent", in: app)
		XCTAssertTrue(delete.waitForExistence(timeout: 5), "The row's menu should offer Delete")
		attachScreenshot("list-1-menu", of: app, in: self)
		delete.tap()

		let confirm = app.buttons["Delete Agent"].firstMatch
		XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Deleting should ask first")
		XCTAssertTrue(app.staticTexts["Delete Notes?"].exists, "The question should name the agent")
		attachScreenshot("list-2-confirm", of: app, in: self)
		confirm.tap()

		XCTAssertTrue(waitForDisappearance(of: row), "The deleted agent should leave the list")
		XCTAssertTrue(agentRow("Assistant", in: app).exists, "Other agents should stay")
		attachScreenshot("list-3-deleted", of: app, in: self)
	}

	@MainActor
	func testDeleteFromTheChatReturnsToTheList() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		openAgentsTab(in: app)
		openAgentSettings(for: "Notes", in: app)
		let more = app.navigationBars["Notes Settings"].buttons["More"]
		more.tap()
		let delete = menuItemLabeled("Delete agent", in: app)
		XCTAssertTrue(delete.waitForExistence(timeout: 5), "Settings should offer Delete")
		delete.tap()

		let confirm = app.buttons["Delete Agent"].firstMatch
		XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Deleting should ask first")
		attachScreenshot("chat-1-confirm", of: app, in: self)
		confirm.tap()

		XCTAssertTrue(
			waitForDisappearance(of: app.navigationBars["Notes Settings"]), "The deleted agent's settings should close")
		let list = app.navigationBars["Agents"]
		let returned = list.waitForExistence(timeout: 5)
		attachScreenshot("chat-2-deleted", of: app, in: self)
		XCTAssertTrue(returned, "Deleting from the chat should go back to the list")
		XCTAssertFalse(app.staticTexts["Agent Not Found"].exists, "A deleted agent should not leave an error screen")
		XCTAssertTrue(agentRow("Assistant", in: app).waitForExistence(timeout: 5))
		XCTAssertFalse(agentRow("Notes", in: app).exists, "The deleted agent should leave the list")
	}
}
#endif
