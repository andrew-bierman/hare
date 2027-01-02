import XCTest

/// Account deletion from the Account tab, and where provider keys (BYOK) are managed.
final class AccountUITests: XCTestCase {
	@MainActor
	func testDeleteAccountCanBeCancelled() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		let alert = askToDeleteAccount(in: app)
		XCTAssertTrue(
			alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "cannot be undone")).firstMatch.exists,
			"The confirmation should say deletion is permanent")
		alert.buttons["Cancel"].tap()

		XCTAssertTrue(waitForDisappearance(of: alert), "Cancel should close the confirmation")
		XCTAssertTrue(app.navigationBars["Account"].exists, "Cancel should keep the member signed in")
		XCTAssertTrue(app.buttons["deleteAccountButton"].isEnabled, "Deletion should stay available")
	}

	@MainActor
	func testDeleteAccountReturnsToSignIn() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		askToDeleteAccount(in: app).buttons["Delete Account"].tap()

		XCTAssertTrue(
			app.buttons["Sign In with GitHub"].waitForExistence(timeout: 10),
			"Deleting the account should return to the sign-in screen")
		XCTAssertFalse(app.navigationBars["Account"].exists, "The Account screen should be gone")
	}

	@MainActor
	func testDeleteAccountFailureIsShownOnceAndKeepsTheSession() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubDeleteAccountFails", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		askToDeleteAccount(in: app).buttons["Delete Account"].tap()

		let error = element("deleteAccountError", in: app)
		if !error.waitForExistence(timeout: 5) { app.swipeUp() }
		XCTAssertTrue(error.waitForExistence(timeout: 5), "A refused deletion should explain itself on the Account screen")
		XCTAssertFalse(
			app.alerts["Something Went Wrong"].waitForExistence(timeout: 2),
			"The app-wide alert should not repeat the error")
		XCTAssertTrue(app.navigationBars["Account"].exists, "A refused deletion should keep the member signed in")
		XCTAssertTrue(waitForEnabled(app.buttons["deleteAccountButton"]), "The member should be able to try again")
	}

	/// Usage shows native BYOK provider keys and allows adding new ones.
	@MainActor
	func testUsagePageShowsNativeProviderKeys() throws {
		let app = launchSignedInApp()
		defer { app.terminate() }
		try skipUnlessCompact(app)

		openTab("Account", in: app)
		scrollToAndTap(app.staticTexts["Usage"], in: app)
		XCTAssertTrue(app.navigationBars["Usage"].waitForExistence(timeout: 8))
		let providerKeysHeader = app.staticTexts
			.matching(NSPredicate(format: "label CONTAINS[c] %@", "Provider Keys (BYOK)"))
			.firstMatch
		XCTAssertTrue(
			scrollUntilExists(providerKeysHeader, in: app),
			"Usage should show the BYOK provider keys section")
		let addButton = element("addProviderKeyButton", in: app)
		scrollToAndTap(addButton, in: app)
		XCTAssertTrue(app.navigationBars["Add Provider Key"].waitForExistence(timeout: 5))
	}

	/// Opens the Account tab, taps Delete Account and returns the confirmation alert.
	@MainActor
	private func askToDeleteAccount(
		in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
	) -> XCUIElement {
		openTab("Account", in: app, file: file, line: line)
		scrollToAndTap(app.buttons["deleteAccountButton"], in: app, file: file, line: line)
		let alert = app.alerts["Delete Account?"]
		XCTAssertTrue(
			alert.waitForExistence(timeout: 5), "Deletion should ask for confirmation first", file: file, line: line)
		return alert
	}
}

/// Temporary: wide-screen pictures for review. Not for merging.
final class ArchiveWidePictureUITests: XCTestCase {
	@MainActor
	func testWidePictures() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		#if os(macOS)
			attachScreenshot("mac-home", of: app, in: self)
			select(sidebarItem("Agents", in: app))
			XCTAssertTrue(agentRow("Assistant", in: app).waitForExistence(timeout: 10))
			attachScreenshot("mac-list", of: app, in: self)
			let more = app.descendants(matching: .any)
				.matching(NSPredicate(format: "label == %@", "More actions for Assistant")).firstMatch
			XCTAssertTrue(more.waitForExistence(timeout: 8))
			more.click()
			XCTAssertTrue(app.menuItems["Archive agent"].firstMatch.waitForExistence(timeout: 5))
			let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
			screen.name = "mac-row-menu"
			screen.lifetime = .keepAlways
			add(screen)
			let settings = app.menuItems["Settings"].firstMatch.exists
				? app.menuItems["Settings"].firstMatch : app.menuItems["Agent Settings"].firstMatch
			XCTAssertTrue(settings.exists)
			settings.click()
			let archive = app.buttons["settingsArchiveAgent"].firstMatch
			var swipes = 0
			while !(archive.exists && archive.isHittable) && swipes < 12 {
				app.scrollViews.allElementsBoundByIndex.last?.scroll(byDeltaX: 0, deltaY: -400)
				swipes += 1
			}
			attachScreenshot("mac-settings", of: app, in: self)
			XCTAssertTrue(archive.exists)
		#else
			attachScreenshot("ipad-home", of: app, in: self)
			openAgentsTab(in: app)
			attachScreenshot("ipad-list", of: app, in: self)
			let more = app.buttons["More actions for Assistant"].firstMatch
			XCTAssertTrue(more.waitForExistence(timeout: 8))
			more.tap()
			XCTAssertTrue(menuItemLabeled("Archive agent", in: app).waitForExistence(timeout: 5))
			attachScreenshot("ipad-row-menu", of: app, in: self)
		#endif
	}
}
