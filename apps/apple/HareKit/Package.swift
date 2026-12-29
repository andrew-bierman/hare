// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "HareKit",
	platforms: [.iOS(.v18), .macOS(.v15), .watchOS(.v11), .tvOS(.v18)],
	products: [
		.library(name: "HareKit", targets: ["HareKit"]),
		.library(name: "HareUI", targets: ["HareUI"]),
	],
	dependencies: [
		.package(url: "https://github.com/pointfreeco/swift-sharing", from: "2.0.0"),
		.package(url: "https://github.com/andrew-bierman/swift-ai-elements", branch: "main"),
	],
	targets: [
		.target(
			name: "HareKit",
			dependencies: [
				.product(name: "Sharing", package: "swift-sharing"),
			]
		),
		.target(
			name: "HareUI",
			dependencies: [
				"HareKit",
				.product(name: "AIElementsSwift", package: "swift-ai-elements"),
			]
		),
		.testTarget(
			name: "HareKitTests",
			dependencies: ["HareKit"]
		),
		.testTarget(
			name: "HareUITests",
			dependencies: ["HareUI", "HareKit"]
		),
	]
)
