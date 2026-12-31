import XCTest

/// Signed-out RootView: the welcome screen and its sign-in controls, before any stored session.
final class SignInUITests: XCTestCase {
	@MainActor
	func testSignedOutLaunchShowsWelcomeAndSignInControls() {
		let app = launchSignedOutApp()
		defer { app.terminate() }

		XCTAssertTrue(app.staticTexts["Hare"].waitForExistence(timeout: 15), "Welcome title should show")
		XCTAssertTrue(
			app.staticTexts["Sign in to chat with your organization's agents."].exists,
			"Welcome copy should explain sign-in")
		XCTAssertFalse(app.tabBars.buttons["Home"].exists, "Signed-out launch should not show the signed-in tabs")

		let github = app.buttons["Sign In with GitHub"]
		XCTAssertTrue(github.waitForExistence(timeout: 8), "GitHub sign-in button should be present")
		XCTAssertTrue(github.isEnabled, "GitHub sign-in should be enabled before signing in")
		XCTAssertTrue(github.isHittable, "GitHub sign-in should be tappable")
		XCTAssertGreaterThan(github.frame.width, 100, "GitHub sign-in button should have a real tap target")
		XCTAssertGreaterThan(github.frame.height, 24, "GitHub sign-in button should have a real tap target")

		let apple = elementLabeled("Sign in with Apple", in: app)
		XCTAssertTrue(apple.waitForExistence(timeout: 8), "Apple sign-in button should be present")
		XCTAssertTrue(apple.isEnabled, "Apple sign-in should be enabled before signing in")
		XCTAssertTrue(apple.isHittable, "Apple sign-in should be tappable")
		XCTAssertLessThan(apple.frame.height, 100, "Apple sign-in should be button sized")

		XCTAssertTrue(
			elementLabeled("Privacy Policy", in: app).waitForExistence(timeout: 5),
			"Privacy Policy link should be shown")
		XCTAssertTrue(
			app.staticTexts[
				"Chat and voice data may be sent to third-party AI providers, subject to their terms and privacy policies."
			].exists,
			"AI data-sharing notice should be shown on the welcome screen")
		XCTAssertFalse(
			app.staticTexts["Organization"].exists, "Signed-out launch should stay on the welcome screen")
	}
}
