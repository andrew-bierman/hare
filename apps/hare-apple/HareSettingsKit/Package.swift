// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "HareSettingsKit",
	platforms: [.iOS(.v18), .macOS(.v15)],
	products: [.library(name: "HareSettingsKit", targets: ["HareSettingsKit"])],
	dependencies: [
		.package(path: "../HareKit"),
		// Renders the server-built settings spec (J1) with native controls.
		.package(url: "https://github.com/vercel-labs/json-render", from: "0.24.0"),
	],
	targets: [
		.target(
			name: "HareSettingsKit",
			dependencies: [
				.product(name: "HareKit", package: "HareKit"),
				"HareSettingsUI",
				.product(name: "JSONRenderCore", package: "json-render"),
				.product(name: "JSONRenderSwiftUI", package: "json-render"),
			]
		),
		// The settings spec's native catalog. Swift 5 mode, like json-render's own SwiftUI target: its render
		// context isn't Sendable.
		.target(
			name: "HareSettingsUI",
			dependencies: [
				.product(name: "JSONRenderCore", package: "json-render"),
				.product(name: "JSONRenderSwiftUI", package: "json-render"),
			],
			swiftSettings: [.swiftLanguageMode(.v5)]
		),
		.testTarget(
			name: "HareSettingsKitTests",
			dependencies: [
				"HareSettingsKit",
				.product(name: "HareKit", package: "HareKit"),
				.product(name: "JSONRenderCore", package: "json-render"),
			]
		),
	]
)
