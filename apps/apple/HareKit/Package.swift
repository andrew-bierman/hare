// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "HareKit",
	platforms: [.iOS(.v18), .macOS(.v15), .watchOS(.v11), .tvOS(.v18)],
	products: [.library(name: "HareKit", targets: ["HareKit"])],
	dependencies: [
		.package(url: "https://github.com/pointfreeco/swift-sharing", from: "2.0.0"),
	],
	targets: [
		.target(
			name: "HareKit",
			dependencies: [
				.product(name: "Sharing", package: "swift-sharing"),
			]
		),
		.testTarget(
			name: "HareKitTests",
			dependencies: ["HareKit"]
		),
	]
)
