// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "HareKit",
	platforms: [.iOS(.v18), .macOS(.v15)],
	products: [.library(name: "HareKit", targets: ["HareKit"])],
	dependencies: [
		// Renders the server-built settings spec (J1) with native controls.
		.package(url: "https://github.com/vercel-labs/json-render", from: "0.24.0"),
	],
	targets: [
		.target(
			name: "HareKit",
			dependencies: [
				.product(name: "JSONRenderCore", package: "json-render"),
				.product(name: "JSONRenderSwiftUI", package: "json-render"),
			]
		),
		.testTarget(
			name: "HareKitTests",
			dependencies: ["HareKit", .product(name: "JSONRenderCore", package: "json-render")]
		),
	]
)
