import XCTest

/// Temporary screenshot capture for the #1155 follow-up: writes PNGs to the mini's shots dir.
final class ScreenshotShotsUITests: XCTestCase {
	private func writeShot(_ name: String) {
		let url = URL(fileURLWithPath: "/Users/andrewbierman/.cache/fleet-apple/shots/\(name).png")
		try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
		try? XCUIScreen.main.screenshot().pngRepresentation.write(to: url)
	}

	@MainActor
	func testShotConnectedApps() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES", "-HareStubMcpServers", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentChat(named: "Assistant", in: app)
		let needYou = app.navigationBars["Assistant"].buttons["3 Connected Apps Need You"]
		XCTAssertTrue(needYou.waitForExistence(timeout: 8))
		needYou.tap()
		XCTAssertTrue(app.navigationBars["MCP Apps"].waitForExistence(timeout: 10))
		RunLoop.current.run(until: Date().addingTimeInterval(1))
		writeShot("connected-apps")
	}

	@MainActor
	func testShotMemory() throws {
		let app = launchSignedInApp(extraArguments: ["-HareAIDataSharingAcknowledged", "YES"])
		defer { app.terminate() }
		try skipUnlessCompact(app)
		openAgentsTab(in: app)
		openAgentSettings(for: "Assistant", in: app)
		openMemory(fromSettingsOf: "Assistant", in: app)
		XCTAssertTrue(app.navigationBars["Your Memory"].waitForExistence(timeout: 8))
		RunLoop.current.run(until: Date().addingTimeInterval(1))
		writeShot("memory")
	}
}
