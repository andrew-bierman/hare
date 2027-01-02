import XCTest

#if os(iOS)
/// Archiving, restoring and deleting an agent from the list, through the buttons on screen.
final class ArchiveAgentUITests: XCTestCase {
	@MainActor
	func testArchiveFindRestoreThenDelete() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		XCTAssertTrue(
			app.buttons["More actions for Assistant"].waitForExistence(timeout: 8), "Home should offer the same button")
		attachScreenshot("00-home", of: app, in: self)
		openAgentsTab(in: app)
		app.buttons["New Agent"].firstMatch.tap()
		let name = app.textFields["newAgentName"]
		XCTAssertTrue(name.waitForExistence(timeout: 8))
		// The field starts with the template's name: tap at its end and clear it.
		name.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
		let prefilled = (name.value as? String)?.count ?? 0
		name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: prefilled) + "Throwaway")
		let create = app.buttons["Create"].firstMatch
		XCTAssertTrue(create.waitForExistence(timeout: 5))
		create.tap()
		let row = agentRow("Throwaway", in: app)
		let more = app.buttons["More actions for Throwaway"]
		XCTAssertTrue(more.waitForExistence(timeout: 8), "Each agent should show a More button")
		attachScreenshot("01-list", of: app, in: self)

		more.tap()
		let archive = menuItemLabeled("Archive agent", in: app)
		XCTAssertTrue(archive.waitForExistence(timeout: 5))
		attachScreenshot("02-menu", of: app, in: self)
		archive.tap()
		XCTAssertTrue(waitForDisappearance(of: row), "An archived agent should leave the list")

		let archived = app.buttons["archivedAgents"]
		XCTAssertTrue(archived.waitForExistence(timeout: 5), "The list should lead to the archived agents")
		attachScreenshot("03-list-with-archived", of: app, in: self)
		archived.tap()
		let restore = app.buttons["Restore Throwaway"]
		XCTAssertTrue(restore.waitForExistence(timeout: 5))
		attachScreenshot("04-archived", of: app, in: self)
		restore.tap()
		XCTAssertTrue(app.staticTexts["No Archived Agents"].waitForExistence(timeout: 5))
		attachScreenshot("05-archived-empty", of: app, in: self)
		app.navigationBars["Archived"].buttons.firstMatch.tap()
		XCTAssertTrue(row.waitForExistence(timeout: 5), "A restored agent should be back")

		// Across the whole row, as a thumb would; a swipe over the name alone reads as a tap.
		app.cells.containing(.staticText, identifier: "Throwaway").firstMatch.swipeLeft()
		XCTAssertTrue(app.buttons["Archive"].waitForExistence(timeout: 5), "Swiping should offer Archive")
		let delete = app.buttons["Delete"].firstMatch
		XCTAssertTrue(delete.exists, "Swiping should offer Delete")
		attachScreenshot("06-swipe", of: app, in: self)
		delete.tap()
		let confirm = app.buttons["Delete Agent"].firstMatch
		XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Deleting should ask first")
		attachScreenshot("07-delete-confirm", of: app, in: self)
		confirm.tap()
		XCTAssertTrue(waitForDisappearance(of: row), "The deleted agent should leave the list")
	}

	@MainActor
	func testSettingsEndWithArchiveAndDelete() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		openAgentsTab(in: app)
		openAgentSettings(for: "Notes", in: app)
		let archive = app.buttons["settingsArchiveAgent"]
		var swipes = 0
		while !(archive.exists && archive.isHittable) && swipes < 10 {
			app.swipeUp()
			swipes += 1
		}
		XCTAssertTrue(archive.isHittable, "The settings should end with Archive")
		XCTAssertTrue(app.buttons["settingsDeleteAgent"].exists)
		attachScreenshot("08-settings-bottom", of: app, in: self)
		archive.tap()
		XCTAssertTrue(app.navigationBars["Agents"].waitForExistence(timeout: 8), "Archiving should return to the list")
		XCTAssertTrue(waitForDisappearance(of: agentRow("Notes", in: app)))
	}
}
#endif
