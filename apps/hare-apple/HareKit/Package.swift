// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "HareKit",
	platforms: [.iOS(.v18), .macOS(.v15), .watchOS(.v11), .tvOS(.v18)],
	products: [.library(name: "HareKit", targets: ["HareKit"])],
	targets: [
		.target(name: "HareKit"),
		.testTarget(
			name: "HareKitTests",
			dependencies: ["HareKit"]
		),
	]
)
