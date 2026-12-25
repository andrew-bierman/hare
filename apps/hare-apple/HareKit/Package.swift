// swift-tools-version: 6.0
import PackageDescription

/// Agent settings are edited on iPhone, iPad and Mac only; json-render doesn't support watchOS or tvOS.
let settingsPlatforms: [Platform] = [.iOS, .macOS]

let package = Package(
	name: "HareKit",
	platforms: [.iOS(.v18), .macOS(.v15), .watchOS(.v11), .tvOS(.v18)],
	products: [.library(name: "HareKit", targets: ["HareKit"])],
	dependencies: [
		// Renders the server-built settings spec (J1) with native controls.
		.package(url: "https://github.com/vercel-labs/json-render", from: "0.24.0"),
	],
	targets: [
		.target(
			name: "HareKit",
			dependencies: [
				.target(name: "HareSettingsUI", condition: .when(platforms: settingsPlatforms)),
				.product(name: "JSONRenderCore", package: "json-render", condition: .when(platforms: settingsPlatforms)),
				.product(name: "JSONRenderSwiftUI", package: "json-render", condition: .when(platforms: settingsPlatforms)),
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
			name: "HareKitTests",
			dependencies: ["HareKit", .product(name: "JSONRenderCore", package: "json-render")]
		),
	]
)
