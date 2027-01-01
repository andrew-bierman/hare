import XCTest

/// Shared launch arguments and queries for Hare's XCUITest suite.
///
/// The app's Debug build honors `-HareStubData YES` (HareApp.swift) so tests run
/// against StubHareClient's sample org/agents/chat socket with no network or credentials.
enum HareUITestSupport {
	/// Launch arguments that keep the app signed in against the stub client.
	static let signedInArguments = [
		"-HareStubData", "YES",
		"-HareResetDraft", "YES",
		// A Mac otherwise restores the last run's windows, which may be none.
		"-ApplePersistenceIgnoreState", "YES",
		"-AppleLanguages", "(en)",
		"-AppleLocale", "en_US",
	]

	/// The largest accessibility text size. iOS ignores a name it does not know and keeps the default size, so
	/// these are the system's own short names, not the ones in UIKit's Swift API.
	static let largestTextArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]

	/// Launch arguments that keep the real APIClient (signed out on a fresh simulator).
	static let signedOutArguments = [
		"-HareStubData", "NO",
		"-ApplePersistenceIgnoreState", "YES",
		"-AppleLanguages", "(en)",
		"-AppleLocale", "en_US",
	]
}

/// Launches the app signed in on StubHareClient's sample data.
@MainActor
func launchSignedInApp(extraArguments: [String] = []) -> XCUIApplication {
	#if os(iOS)
		// An upright iPad hides the agent list behind the chat.
		if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
	#endif
	let app = XCUIApplication()
	app.launchArguments = HareUITestSupport.signedInArguments + extraArguments
	app.launch()
	// At the largest text size the agents start below the fold, where a list has not built their rows yet.
	let loaded = extraArguments.contains(HareUITestSupport.largestTextArguments[1])
		? app.navigationBars["Home"] : agentRow("Assistant", in: app)
	XCTAssertTrue(loaded.waitForExistence(timeout: 20), "Stub signed-in launch should load the sample agents")
	return app
}

/// An agent's row in a list. A Mac exposes the row as one button labelled "name, model", with no text inside.
@MainActor
func agentRow(_ name: String, in app: XCUIApplication) -> XCUIElement {
	#if os(macOS)
		app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", name, "\(name), ")).firstMatch
	#else
		app.staticTexts[name].firstMatch
	#endif
}

/// Launches the app with no stored session so RootView shows SignInView.
@MainActor
func launchSignedOutApp(extraArguments: [String] = []) -> XCUIApplication {
	let app = XCUIApplication()
	app.launchArguments = HareUITestSupport.signedOutArguments + extraArguments
	app.launch()
	return app
}

/// iPhone-style compact layout tests skip on iPad/Mac where the regular-width sidebar shell is shown instead.
@MainActor
func skipUnlessCompact(_ app: XCUIApplication) throws {
	let width = app.windows.firstMatch.frame.width
	if width >= 700 {
		throw XCTSkip("Compact-width UI test; SplitViewUITests covers regular width.")
	}
}

/// Regular-width layout tests run on iPad/Mac (and larger Duo displays) and skip on compact iPhones.
@MainActor
func skipUnlessRegularWidth(_ app: XCUIApplication) throws {
	let width = app.windows.firstMatch.frame.width
	if width < 700 {
		throw XCTSkip("Regular-width UI tests need iPad/Mac (or a wide Duo display).")
	}
}

/// Taps, or clicks on a Mac.
@MainActor
func select(_ element: XCUIElement) {
	#if os(macOS)
		element.click()
	#else
		element.tap()
	#endif
}

#if os(macOS)
	/// Gives the window a usual size: it opens at whatever size it last had on this Mac.
	@MainActor
	func resizeWindow(of app: XCUIApplication, to size: CGSize = CGSize(width: 1240, height: 860)) {
		let window = app.windows.firstMatch
		guard window.waitForExistence(timeout: 10) else { return }
		// Up first, so there is room to grow. The list column's title bar has nothing in it to click by mistake.
		let titleBar = window.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 340, dy: 26))
		titleBar.click(
			forDuration: 0.2, thenDragTo: titleBar.withOffset(CGVector(dx: 0, dy: 40 - window.frame.minY)))
		let corner = window.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 1))
			.withOffset(CGVector(dx: -3, dy: -3))
		corner.click(
			forDuration: 0.2,
			thenDragTo: corner.withOffset(
				CGVector(dx: size.width - window.frame.width, dy: size.height - window.frame.height)))
		// Then to the right edge, so an alert from another app in the middle of the screen misses the chat.
		if let screen = NSScreen.main {
			titleBar.click(
				forDuration: 0.2,
				thenDragTo: titleBar.withOffset(CGVector(dx: screen.frame.maxX - window.frame.maxX, dy: 0)))
		}
	}
#endif

/// Drags vertically inside a regular-width column so a split-view swipe doesn't land in a peer column
/// (sidebar or chat detail). `columnX` is a screen x-coordinate inside the target column.
@MainActor
func dragColumn(
	in app: XCUIApplication, columnX: CGFloat, from startY: CGFloat, to endY: CGFloat
) {
	let window = app.windows.firstMatch
	let frame = window.frame
	guard frame.width > 0 else { return }
	let dx = min(max((columnX - frame.minX) / frame.width, 0.05), 0.95)
	let start = window.coordinate(withNormalizedOffset: CGVector(dx: dx, dy: startY))
	let end = window.coordinate(withNormalizedOffset: CGVector(dx: dx, dy: endY))
	start.press(forDuration: 0.05, thenDragTo: end)
}

/// Scrolls a regular-width column up until `element` exists. Use a screen x-coordinate from a header or row
/// already visible in that column so the swipe doesn't land in the sidebar or chat detail beside it.
@MainActor
func scrollColumnUntilExists(
	_ element: XCUIElement, in app: XCUIApplication, columnX: CGFloat, maxSwipes: Int = 12
) -> Bool {
	if element.waitForExistence(timeout: 2) { return true }
	for _ in 0..<maxSwipes {
		dragColumn(in: app, columnX: columnX, from: 0.65, to: 0.3)
		if element.waitForExistence(timeout: 1) { return true }
	}
	return false
}

/// A row in the regular-width sidebar. The `.sidebarAdaptable` tab sidebar and the Mac sidebar can expose
/// rows as buttons, cells or static text depending on OS and presentation; match any of them.
@MainActor
func sidebarItem(_ title: String, in app: XCUIApplication, timeout: TimeInterval = 10) -> XCUIElement {
	let deadline = Date().addingTimeInterval(timeout)
	var toggledSidebar = false
	repeat {
		let button = app.buttons[title].firstMatch
		if button.exists, button.isHittable { return button }
		let text = app.staticTexts[title].firstMatch
		if text.exists, text.isHittable { return text }
		let cell = app.cells[title].firstMatch
		if cell.exists, cell.isHittable { return cell }
		if !toggledSidebar {
			let toggle = app.buttons["ToggleSideBar"].firstMatch
			if toggle.exists, toggle.isHittable {
				toggle.tap()
				toggledSidebar = true
				RunLoop.current.run(until: Date().addingTimeInterval(0.8))
				continue
			}
		}
		RunLoop.current.run(until: Date().addingTimeInterval(0.2))
	} while Date() < deadline
	return app.staticTexts[title].firstMatch
}

/// Opens the sidebar if it is closed: an iPad may start with its tabs in a bar at the top.
@MainActor
func revealSidebar(in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
	if sidebarItem("Members", in: app, timeout: 5).isHittable { return }
	let toggle = app.buttons.matching(
		NSPredicate(format: "identifier == %@ OR label CONTAINS[c] %@", "ToggleSidebar", "Sidebar")
	).firstMatch
	if toggle.waitForExistence(timeout: 5) { select(toggle) }
	let members = sidebarItem("Members", in: app, timeout: 5)
	XCTAssertTrue(members.exists && members.isHittable, "The sidebar should open", file: file, line: line)
}

/// Finds a tab bar button, falling back to a plain button if the OS exposes tabs differently. An open chat
/// covers the tab bar, so this goes back from it first.
@MainActor
func tabButton(_ title: String, in app: XCUIApplication) -> XCUIElement {
	if !app.tabBars.firstMatch.exists, element("chatMoreMenu", in: app).exists {
		let back = app.navigationBars.buttons.firstMatch
		if back.exists { back.tap() }
	}
	let tabBarButton = app.tabBars.buttons[title]
	if tabBarButton.waitForExistence(timeout: 10) {
		return tabBarButton
	}
	return app.buttons[title]
}

@MainActor
func openTab(_ title: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
	let button = tabButton(title, in: app)
	XCTAssertTrue(button.exists, "\(title) tab should exist", file: file, line: line)
	button.tap()
	XCTAssertTrue(
		app.navigationBars[title].waitForExistence(timeout: 8),
		"\(title) tab should show its navigation title",
		file: file, line: line)
}

/// Returned the Agents screen's search field, expanding a collapsed search control or pulling down if needed.
@MainActor
func revealSearchField(_ prompt: String, in app: XCUIApplication, timeout: TimeInterval = 8) -> XCUIElement {
	let field = app.searchFields[prompt]
	if field.waitForExistence(timeout: 2) { return field }
	let searchButton = app.buttons["Search"]
	if searchButton.waitForExistence(timeout: 2) {
		searchButton.tap()
		if field.waitForExistence(timeout: timeout) { return field }
	}
	// A Mac has nothing to pull down: a collapsed toolbar search is still a search field, without the prompt.
	#if os(iOS)
		app.swipeDown()
		if field.waitForExistence(timeout: timeout) { return field }
	#endif
	return app.searchFields.firstMatch
}

/// Taps the "Agents" tab and waits for its list screen.
@MainActor
func openAgentsTab(in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
	// Regular-width shells (iPad, Mac) show Agents in the sidebar, not a tab bar.
	if !app.tabBars.buttons["Agents"].exists {
		let item = sidebarItem("Agents", in: app)
		XCTAssertTrue(item.exists, "Agents sidebar item should exist", file: file, line: line)
		item.tap()
	} else {
		openTab("Agents", in: app, file: file, line: line)
	}
	XCTAssertTrue(
		app.staticTexts["Assistant"].waitForExistence(timeout: 10),
		"Agents tab should load the agent rows",
		file: file, line: line)
}

/// A SwiftUI Link may be exposed as a link or a button depending on OS; match either by label.
@MainActor
func elementLabeled(_ label: String, in app: XCUIApplication) -> XCUIElement {
	let button = app.buttons[label]
	if button.exists { return button }
	let link = app.links[label]
	if link.exists { return link }
	return app.descendants(matching: .any)
		.matching(NSPredicate(format: "label == %@", label))
		.firstMatch
}

/// A menu item may be exposed as a button or a menu item depending on OS.
@MainActor
func menuItemLabeled(_ label: String, in app: XCUIApplication, timeout: TimeInterval = 6) -> XCUIElement {
	let button = app.buttons[label]
	if button.waitForExistence(timeout: timeout) { return button }
	return app.menuItems[label]
}

/// Opens the chat's More menu and returns one of its actions.
@MainActor
func chatMoreItem(
	_ label: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
) -> XCUIElement {
	let more = app.descendants(matching: .any)["chatMoreMenu"].firstMatch
	XCTAssertTrue(more.waitForExistence(timeout: 8), "Chat should offer the More menu", file: file, line: line)
	select(more)
	let item = menuItemLabeled(label, in: app, timeout: 8)
	XCTAssertTrue(item.waitForExistence(timeout: 8), "More menu should offer \(label)", file: file, line: line)
	return item
}

/// Taps an agent row and waits for its ChatView navigation title.
@MainActor
func openAgentChat(
	named name: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
) {
	let rowButton = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
	let row = rowButton.waitForExistence(timeout: 2) ? rowButton : app.staticTexts[name].firstMatch
	XCTAssertTrue(row.waitForExistence(timeout: 10), "\(name) row should exist", file: file, line: line)
	row.tap()
	XCTAssertTrue(
		app.navigationBars[name].waitForExistence(timeout: 10),
		"\(name) chat should open",
		file: file, line: line)
}

/// Accepts the first-use AI data-sharing sheet when it appears; a persisted acknowledgement is fine too.
@MainActor
func agreeToAIConsentIfNeeded(in app: XCUIApplication) {
	let sheetTitle = app.navigationBars["AI Data Sharing"]
	guard sheetTitle.waitForExistence(timeout: 6) else { return }
	let agree = app.buttons["Agree and Continue"]
	scrollSheetToVisible(agree, in: app)
	XCTAssertTrue(agree.exists && agree.isHittable, "AI consent sheet should offer Agree")
	agree.tap()
	XCTAssertTrue(waitForDisappearance(of: sheetTitle, timeout: 8), "AI consent sheet should dismiss after agreeing")
}

/// Drags the chat thread down to dismiss the keyboard and bring the latest messages into view.
/// With the keyboard up, the thread can stay scrolled above the viewport, where lazy rows are not
/// materialized in the accessibility hierarchy until the thread is pulled back down.
@MainActor
func revealThreadMessages(in app: XCUIApplication) {
	let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
	let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
	start.press(forDuration: 0.1, thenDragTo: end)
}

/// Checks whether a SwiftUI `LabeledContent(label, value: value)` or standalone text is shown.
@MainActor
func labeledValueExists(
	_ label: String, value: String, in app: XCUIApplication, timeout: TimeInterval = 5
) -> Bool {
	if app.staticTexts[value].waitForExistence(timeout: 1) { return true }
	let predicate = NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", value, value)
	return app.descendants(matching: .any).matching(predicate).firstMatch.waitForExistence(timeout: timeout)
}

/// Focuses a SwiftUI text field/view and types text, retrying focus if the first tap was absorbed by a transition.
@MainActor
func focusAndType(_ text: String, into element: XCUIElement, in app: XCUIApplication) {
	element.tap()
	if !app.keyboards.firstMatch.waitForExistence(timeout: 2) {
		element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
		_ = app.keyboards.firstMatch.waitForExistence(timeout: 2)
	}
	if let existing = element.value as? String, !existing.isEmpty, existing != "Message" {
		let deletes = String(repeating: XCUIKeyboardKey.delete.rawValue, count: existing.count)
		element.typeText(deletes)
	}
	element.typeText(text)
	// A tap right after the last keystroke can be dropped while the composer settles (#1181).
	RunLoop.current.run(until: Date().addingTimeInterval(0.4))
}

/// The chat composer is a vertical TextField, exposed as a text field or text view by iOS.
@MainActor
func waitForMessageComposer(in app: XCUIApplication, timeout: TimeInterval = 10) -> XCUIElement {
	let textField = app.textFields["Message"]
	let textView = app.textViews["Message"]
	let deadline = Date().addingTimeInterval(timeout)
	while Date() < deadline {
		if textField.exists { return textField }
		if textView.exists { return textView }
		if app.buttons["Send"].exists, app.textFields.firstMatch.exists {
			return app.textFields.firstMatch
		}
		RunLoop.current.run(until: Date().addingTimeInterval(0.2))
	}
	if textField.exists { return textField }
	if textView.exists { return textView }
	return app.textFields.firstMatch
}

@MainActor
func waitForDisappearance(of element: XCUIElement, timeout: TimeInterval = 8) -> Bool {
	if !element.exists { return true }
	let expectation = XCTNSPredicateExpectation(
		predicate: NSPredicate(format: "exists == false"), object: element)
	return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
}

@MainActor
func waitForEnabled(_ element: XCUIElement, timeout: TimeInterval = 8) -> Bool {
	if !element.exists { _ = element.waitForExistence(timeout: timeout) }
	let expectation = XCTNSPredicateExpectation(
		predicate: NSPredicate(format: "enabled == true"), object: element)
	return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
}

/// Pass Send as `element("chatSend", in:)`: its label turns to "Queue message" while a reply runs.
@MainActor
func waitForDisabled(_ element: XCUIElement, timeout: TimeInterval = 8) -> Bool {
	if !element.exists { return false }
	let expectation = XCTNSPredicateExpectation(
		predicate: NSPredicate(format: "enabled == false"), object: element)
	return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
}

/// Swipes up within a presented half-height sheet until `element` is on screen and hittable.
/// Half-screen detent sheets (e.g. AI Data Sharing) can place their actions below the fold.
@MainActor
func scrollSheetToVisible(_ element: XCUIElement, in app: XCUIApplication, maxSwipes: Int = 6) {
	var swipes = 0
	while !(element.exists && element.isHittable) && swipes < maxSwipes {
		app.swipeUp()
		swipes += 1
	}
}

/// Scrolls a form or list until `element` is on screen and tappable, then taps it.
@MainActor
func scrollToAndTap(
	_ element: XCUIElement, in app: XCUIApplication, maxSwipes: Int = 6,
	file: StaticString = #filePath, line: UInt = #line
) {
	var swipes = 0
	while !(element.exists && element.isHittable) && swipes < maxSwipes {
		app.swipeUp()
		swipes += 1
	}
	XCTAssertTrue(element.exists, "Expected element to exist after scrolling", file: file, line: line)
	XCTAssertTrue(element.isHittable, "Expected element to be tappable after scrolling", file: file, line: line)
	element.tap()
}

/// Scrolls a list until `element` exists: rows below the fold aren't in the hierarchy until they are near.
@MainActor
func scrollUntilExists(_ element: XCUIElement, in app: XCUIApplication, maxSwipes: Int = 12) -> Bool {
	if element.waitForExistence(timeout: 2) { return true }
	for _ in 0..<maxSwipes {
		// Slowly: a flick could carry a row past the screen between two checks.
		app.swipeUp(velocity: .slow)
		if element.waitForExistence(timeout: 1) { return true }
	}
	return false
}

/// Any element with this accessibility identifier, whatever type the OS exposes it as.
@MainActor
func element(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
	app.descendants(matching: .any).matching(identifier: identifier).firstMatch
}

/// Flips a SwiftUI Toggle, which is exposed as a Switch row wrapping a nested Switch for the actual control.
/// Tapping the row's center hits the label, so tap the nested control or the trailing edge, and confirm the
/// value changed so a tap swallowed during a Form or sheet transition is retried cleanly.
@MainActor
func flipSwitch(_ row: XCUIElement) {
	let control = row.switches.firstMatch
	let hasControl = control.waitForExistence(timeout: 2)
	let target = hasControl ? control : row
	let before = target.value as? String

	if hasControl {
		control.tap()
	} else {
		row.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
	}
	guard let before else { return }

	let changed = NSPredicate(format: "value != %@", before)
	for attempt in 0..<2 {
		let expectation = XCTNSPredicateExpectation(predicate: changed, object: target)
		if XCTWaiter.wait(for: [expectation], timeout: 2) == .completed {
			return
		}
		if attempt == 0 || !hasControl {
			row.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
		} else {
			control.tap()
		}
	}
}

/// Opens an agent's chat from the Agents tab, then its settings sheet, and waits for the form.
@MainActor
func openAgentSettings(
	for name: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
) {
	openAgentChat(named: name, in: app, file: file, line: line)
	let more = app.navigationBars[name].buttons["chatMoreMenu"]
	XCTAssertTrue(more.waitForExistence(timeout: 8), "Chat should offer the More menu", file: file, line: line)
	more.tap()
	let settings = app.buttons["Settings"]
	XCTAssertTrue(settings.waitForExistence(timeout: 8), "More menu should offer Settings", file: file, line: line)
	settings.tap()
	XCTAssertTrue(
		app.navigationBars["\(name) Settings"].waitForExistence(timeout: 10),
		"\(name)'s settings should open", file: file, line: line)
	XCTAssertTrue(
		app.segmentedControls.buttons["General"].waitForExistence(timeout: 10),
		"\(name)'s settings should load their pages", file: file, line: line)
}

/// Opens "Your Memory" from the settings screen's More menu.
@MainActor
func openMemory(
	fromSettingsOf name: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
) {
	let more = app.navigationBars["\(name) Settings"].buttons["More"]
	XCTAssertTrue(more.waitForExistence(timeout: 8), "Settings should have a More menu", file: file, line: line)
	more.tap()
	menuItemLabeled("Your Memory", in: app, timeout: 8).tap()
	XCTAssertTrue(
		app.navigationBars["Your Memory"].waitForExistence(timeout: 8),
		"Your Memory should open", file: file, line: line)
}

/// Connected apps belong in their own sheet: no heading, server state or server action may show outside it.
@MainActor
func assertNoConnectedAppsBanner(
	in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
) {
	let text = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "connected app"))
	XCTAssertEqual(text.count, 0, "No connected apps heading should be pinned here", file: file, line: line)
	let rows = app.descendants(matching: .any)
		.matching(NSPredicate(format: "identifier BEGINSWITH %@ OR identifier BEGINSWITH %@", "mcpServer.", "mcpNotice."))
	XCTAssertEqual(rows.count, 0, "Server rows should only show in the Connected Apps sheet", file: file, line: line)
}

/// Keeps a screenshot in the result bundle, for a flow worth looking at even when it passes.
@MainActor
func attachScreenshot(_ name: String, of app: XCUIApplication, in test: XCTestCase) {
	// On a Mac the app's own screenshot is the whole desktop.
	#if os(macOS)
		let attachment = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
	#else
		// The app's own screenshot is cut off when an iPad is on its side.
		let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
	#endif
	attachment.name = name
	attachment.lifetime = .keepAlways
	test.add(attachment)
}
