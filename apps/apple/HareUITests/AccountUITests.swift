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

	@MainActor
	func testAccountBeingDeletedOffersOnlySignOut() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubDeleteAccount", "closing"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		askToDeleteAccount(in: app).buttons["Delete Account"].tap()

		let message = element("accountClosingMessage", in: app)
		if !message.waitForExistence(timeout: 5) { app.swipeUp() }
		XCTAssertTrue(message.waitForExistence(timeout: 5), "The Account screen should say the account is being deleted")
		XCTAssertFalse(app.buttons["deleteAccountButton"].exists, "Deleting again should not be offered")
		XCTAssertFalse(element("deleteAccountError", in: app).exists, "It is not an error")
		let footer = app.staticTexts
			.matching(NSPredicate(format: "label BEGINSWITH %@", "Deletes your account"))
			.firstMatch
		XCTAssertFalse(footer.exists, "Nothing should explain a button that is not there")
		XCTAssertEqual(
			app.buttons.matching(NSPredicate(format: "label == %@", "Sign Out")).count, 1,
			"There should be one way to sign out")
		attachScreenshot("account-closing", of: app, in: self)

		scrollToAndTap(app.buttons["signOutButton"], in: app)
		XCTAssertTrue(app.buttons["Sign In with GitHub"].waitForExistence(timeout: 10))
	}

	@MainActor
	func testLostDeletionReplyIsNotReportedAsUndone() throws {
		let app = launchSignedInApp(extraArguments: ["-HareStubDeleteAccount", "lost"])
		defer { app.terminate() }
		try skipUnlessCompact(app)

		askToDeleteAccount(in: app).buttons["Delete Account"].tap()
		XCTAssertTrue(waitForEnabled(app.buttons["deleteAccountButton"]), "The member should be able to try again")
		askToDeleteAccount(in: app).buttons["Delete Account"].tap()

		XCTAssertTrue(app.buttons["Sign In with GitHub"].waitForExistence(timeout: 10))
		let notice = app.staticTexts
			.matching(NSPredicate(format: "label BEGINSWITH %@", "We couldn't confirm that your account was deleted"))
			.firstMatch
		XCTAssertTrue(notice.waitForExistence(timeout: 5), "It should not claim the account was kept")
		attachScreenshot("deletion-reply-lost", of: app, in: self)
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
