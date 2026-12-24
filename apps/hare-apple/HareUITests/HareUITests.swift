import XCTest

/// End-to-end UI tests for the Hare app, run with `xcodebuild test -scheme HareUITests`.
///
/// The app is launched with `-HareStubData YES`, which makes `HareApp` use
/// `StubHareClient` (see `HareApp.swift`): signed in, with the "Assistant" and
/// "Notes" agents and a chat socket that replies "Hello from the **stub** agent."
/// to any message. No network, OAuth, or signing secrets are involved, so the
/// tests are deterministic on every destination (iPhone, iPad, Mac).
///
/// The iPhone flow taps through the tab bar (Home -> Agents -> Assistant) and
/// the iPad/Mac flow taps the sidebar, matching how the app presents itself
/// (`AppTabView` vs `AppSplitView`). The chat assertions cover the #412/#487
/// regression: opening an agent must reach the composer, not hang on a
/// compact-size inspector.
@MainActor
final class HareUITests: XCTestCase {
	var app: XCUIApplication!

	override func setUpWithError() throws {
		try super.setUpWithError()
		continueAfterFailure = false
		app = XCUIApplication()
	}

	override func tearDownWithError() throws {
		app.terminate()
		try super.tearDownWithError()
	}

	// MARK: - Launch

	private func launchStub() {
		app.launchArguments = ["-HareStubData", "YES"]
		app.launch()
		// The stub client signs in on launch; wait until the main UI is up.
		// On iPhone this is the tab bar, on iPad/Mac the sidebar.
		XCTAssertTrue(
			waitForElement(matching: "Agents", timeout: 15),
			"Agents destination did not appear after stub launch"
		)
	}

	private var isPhone: Bool {
		#if os(macOS)
			return false
		#else
			return UIDevice.current.userInterfaceIdiom == .phone
		#endif
	}

	// MARK: - Navigation helpers

	/// Opens the Assistant chat from wherever the app currently is.
	private func openAssistantChat() {
		launchStub()
		if isPhone {
			// iPhone: the Agents tab, then the agent row pushes the chat.
			#if os(iOS)
				let tab = app.tabBars.buttons["Agents"]
				XCTAssertTrue(tab.waitForExistence(timeout: 10), "Agents tab not found")
				tab.tap()
			#endif
		} else {
			// iPad / Mac: the sidebar selects the Agents section.
			XCTAssertTrue(tapElement(matching: "Agents", timeout: 10), "Agents sidebar row not found")
		}
		XCTAssertTrue(tapElement(matching: "Assistant", timeout: 10), "Assistant row not found")
		XCTAssertTrue(
			waitForComposer(timeout: 15),
			"Chat composer did not appear after tapping Assistant"
		)
	}

	/// Waits until the chat composer (the "Message" text field) is on screen.
	@discardableResult
	private func waitForComposer(timeout: TimeInterval = 10) -> Bool {
		if app.descendants(matching: .any).matching(identifier: "chat-composer").firstMatch
			.waitForExistence(timeout: timeout) { return true }
		// Fallback: the field by its placeholder label, then any text field.
		if app.textFields["Message"].waitForExistence(timeout: 5) { return true }
		return app.textFields.firstMatch.waitForExistence(timeout: 5)
	}

	/// Waits until the Send button is enabled (draft non-empty and connected).
	@discardableResult
	private func waitForSendEnabled(timeout: TimeInterval = 10) -> Bool {
		let deadline = Date().addingTimeInterval(timeout)
		while Date() < deadline {
			let send = app.descendants(matching: .any).matching(identifier: "chat-send").firstMatch
			if send.exists && send.isEnabled { return true }
			Thread.sleep(forTimeInterval: 0.25)
		}
		return false
	}

	/// Finds the first element whose accessibility label equals `label` (or
	/// starts with it, for rows with a badge/count suffix) and waits for it.
	@discardableResult
	private func waitForElement(matching label: String, timeout: TimeInterval = 10) -> Bool {
		let deadline = Date().addingTimeInterval(timeout)
		while Date() < deadline {
			for element in app.descendants(matching: .any).allElementsBoundByIndex where element.exists {
				if element.label == label || element.label.hasPrefix(label + " ") { return true }
			}
			Thread.sleep(forTimeInterval: 0.25)
		}
		return false
	}

	/// Like `waitForElement`, but taps the first matching element.
	@discardableResult
	private func tapElement(matching label: String, timeout: TimeInterval = 10) -> Bool {
		let deadline = Date().addingTimeInterval(timeout)
		while Date() < deadline {
			for element in app.descendants(matching: .any).allElementsBoundByIndex where element.exists {
				if element.label == label || element.label.hasPrefix(label + " ") {
					element.tap()
					return true
				}
			}
			Thread.sleep(forTimeInterval: 0.25)
		}
		return false
	}

	/// Waits for a static text whose label contains `text` (markdown may split
	/// a message into several static texts, so match on a substring).
	@discardableResult
	private func waitForStaticText(containing text: String, timeout: TimeInterval = 10) -> Bool {
		let deadline = Date().addingTimeInterval(timeout)
		while Date() < deadline {
			for element in app.staticTexts.allElementsBoundByIndex where element.exists {
				if element.label.contains(text) { return true }
			}
			Thread.sleep(forTimeInterval: 0.25)
		}
		return false
	}

	// MARK: - Tests

	/// iPhone: the tab-bar path to an agent's chat (the #412/#487 regression).
	func testIPhoneTabFlowOpensAssistantChat() throws {
		try XCTSkipUnless(isPhone, "iPhone-only tab flow")
		openAssistantChat()
	}

	/// iPad / Mac: the split-view path to an agent's chat.
	func testSplitViewOpensAssistantChat() throws {
		try XCTSkipUnless(!isPhone, "Split-view flow only")
		openAssistantChat()
	}

	/// Send a message in the stub chat and see the stub reply.
	func testSendMessageAndReceiveStubReply() throws {
		openAssistantChat()
		let composer = app.descendants(matching: .any).matching(identifier: "chat-composer").firstMatch
		XCTAssertTrue(composer.waitForExistence(timeout: 10), "Message composer not found")
		composer.tap()
		composer.typeText("Hello, Assistant")
		XCTAssertTrue(waitForSendEnabled(), "Send button never became enabled")
		let send = app.descendants(matching: .any).matching(identifier: "chat-send").firstMatch
		send.tap()
		XCTAssertTrue(
			waitForStaticText(containing: "Hello from the", timeout: 15),
			"Stub reply did not appear in the chat"
		)
	}

	/// Open the agent's settings from the chat toolbar and dismiss it.
	func testSettingsFromChat() throws {
		openAssistantChat()
		let settings = app.descendants(matching: .any).matching(identifier: "agent-settings-button")
		XCTAssertTrue(settings.firstMatch.waitForExistence(timeout: 10), "Settings button not found")
		settings.firstMatch.tap()
		// On iPhone this is a sheet, on iPad/Mac an inspector; both show the
		// agent's settings form with a Done button.
		XCTAssertTrue(
			waitForStaticText(containing: "Assistant Settings", timeout: 10),
			"Assistant Settings screen did not appear"
		)
		let done = app.buttons["Done"]
		XCTAssertTrue(done.waitForExistence(timeout: 10), "Done button not found in settings")
		done.tap()
		XCTAssertTrue(
			waitForComposer(timeout: 10),
			"Chat did not return after dismissing settings"
		)
	}

	/// The Agents destination is reachable and lists the stub agents.
	func testAgentsListShowsStubAgents() throws {
		launchStub()
		if isPhone {
			#if os(iOS)
				let tab = app.tabBars.buttons["Agents"]
				XCTAssertTrue(tab.waitForExistence(timeout: 10))
				tab.tap()
			#endif
		} else {
			let agents = app.buttons["Agents"]
			XCTAssertTrue(agents.waitForExistence(timeout: 10))
			agents.tap()
		}
		XCTAssertTrue(
			waitForElement(matching: "Assistant", timeout: 10),
			"Assistant agent row not found"
		)
		XCTAssertTrue(
			waitForElement(matching: "Notes", timeout: 10),
			"Notes agent row not found"
		)
	}
}
