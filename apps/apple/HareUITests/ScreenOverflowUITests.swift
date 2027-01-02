import XCTest

/// Walks the main screens and fails when text or a control runs past the edge of the screen, at the default
/// text size, at the largest one and in dark mode. Each pass keeps its screenshots for review.
final class ScreenOverflowUITests: XCTestCase {
	@MainActor
	func testScreensFitAtDefaultText() throws {
		try tour(named: "default")
	}

	#if os(iOS)
		@MainActor
		func testScreensFitAtLargestText() throws {
			try tour(named: "largest", arguments: HareUITestSupport.largestTextArguments, pages: 5)
		}

		@MainActor
		func testScreensFitInDarkMode() throws {
			XCUIDevice.shared.appearance = .dark
			defer { XCUIDevice.shared.appearance = .light }
			try tour(named: "dark")
		}
	#endif

	#if os(macOS)
		/// Keeps a picture of the value shown over a bar, which used to be cut off at the top of its box.
		@MainActor
		func testChartShowsTheValueUnderThePointer() throws {
			let app = launchSignedInApp(extraArguments: Self.stubs)
			defer { app.terminate() }
			resizeWindow(of: app)
			select(sidebarItem("Usage", in: app))
			let chart = element("dailySpendChart", in: app)
			XCTAssertTrue(chart.waitForExistence(timeout: 10))
			app.scrollViews.allElementsBoundByIndex.last?.scroll(byDeltaX: 0, deltaY: -400)
			chart.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.7)).hover()
			RunLoop.current.run(until: Date().addingTimeInterval(1))
			attachScreenshot("chart-default-0", of: app, in: self)
		}
	#endif

	private static let stubs = [
		"-HareAIDataSharingAcknowledged", "YES", "-HareStubMcpServers", "YES", "-HareStubActivity", "sample",
	]

	@MainActor
	private func tour(named name: String, arguments: [String] = [], pages: Int = 3) throws {
		continueAfterFailure = true
		var app = launchSignedInApp(extraArguments: Self.stubs + arguments)
		try check("home", name, pages: pages, in: app)
		let isCompact = app.tabBars.buttons["Account"].exists

		if isCompact {
			openTab("Agents", in: app)
			try check("agents", name, pages: 1, in: app)
			openTab("Account", in: app)
			try check("account", name, pages: pages, in: app)
		}
		for title in ["Members", "Usage"] {
			if isCompact {
				app.terminate()
				app = launchSignedInApp(extraArguments: Self.stubs + arguments)
				openTab("Account", in: app)
				scrollToAndTap(app.staticTexts[title].firstMatch, in: app)
			} else {
				revealSidebar(in: app)
				select(sidebarItem(title, in: app))
			}
			RunLoop.current.run(until: Date().addingTimeInterval(1.5))
			try check(title.lowercased(), name, pages: pages, in: app)
		}
		#if os(iOS)
			if !isCompact {
				select(sidebarItem("Account", in: app))
				RunLoop.current.run(until: Date().addingTimeInterval(1))
				try check("account", name, pages: pages, in: app)
			}
		#endif
		app.terminate()

		let chat = ["-HareSelectAgent", "agent_assistant"]
		app = XCUIApplication()
		app.launchArguments = HareUITestSupport.signedInArguments + Self.stubs + arguments + chat + ["-HareShowSettings", "YES"]
		app.launch()
		#if os(macOS)
			let firstPage = app.radioButtons["General"]  // The Mac's segments; its form headings cannot be queried.
		#else
			let firstPage = app.staticTexts["Identity"]
		#endif
		XCTAssertTrue(firstPage.firstMatch.waitForExistence(timeout: 20), "Agent settings should open")
		try check("settings", name, pages: pages + 1, in: app)
		app.terminate()

		app.launchArguments.removeLast(2)
		app.launch()
		select(chatMoreItem("3 Connected Apps Need You", in: app))
		XCTAssertTrue(element("mcpFleetSummary", in: app).waitForExistence(timeout: 10))
		try check("apps", name, pages: 2, in: app)
		app.terminate()

		app = launchSignedOutApp(extraArguments: arguments)
		XCTAssertTrue(app.buttons["Sign in with GitHub"].waitForExistence(timeout: 20))
		try check("signin", name, pages: 1, in: app)
		app.terminate()
	}

	@MainActor
	private func check(_ screen: String, _ name: String, pages: Int, in app: XCUIApplication) throws {
		#if os(macOS)
			if screen != "apps" { resizeWindow(of: app) }  // A sheet covers the title bar.
		#endif
		for page in 0..<pages {
			RunLoop.current.run(until: Date().addingTimeInterval(0.5))
			attachScreenshot("\(screen)-\(name)-\(page)", of: app, in: self)
			try assertNothingRunsOffScreen(in: app, "\(screen), \(name) text, page \(page)")
			guard page + 1 < pages else { return }
			#if os(macOS)
				app.scrollViews.allElementsBoundByIndex.last?.scroll(byDeltaX: 0, deltaY: -400)
			#else
				dragColumn(in: app, columnX: app.windows.firstMatch.frame.maxX * 0.7, from: 0.75, to: 0.25)
			#endif
		}
	}
}
