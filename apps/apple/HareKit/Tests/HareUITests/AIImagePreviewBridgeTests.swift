#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import Foundation
import Testing
@testable import HareUI

@Suite("HareUI image preview bridge")
struct AIImagePreviewBridgeTests {
	@Test func previewStateFlagsAndStatusLabels() {
		let loadingDefault = HareImagePreviewState.loading()
		#expect(loadingDefault.isLoading)
		#expect(!loadingDefault.isReady)
		#expect(!loadingDefault.isFailed)
		#expect(loadingDefault.statusLabel == "Loading image…")

		let loadingCustom = HareImagePreviewState.loading(message: "  Downloading photo… ")
		#expect(loadingCustom.statusLabel == "Downloading photo…")

		let ready = HareImagePreviewState.ready
		#expect(ready.isReady)
		#expect(ready.statusLabel == "Ready")

		let failedDefault = HareImagePreviewState.failed(message: "   ")
		#expect(failedDefault.isFailed)
		#expect(failedDefault.statusLabel == "Failed to load image")

		let failedCustom = HareImagePreviewState.failed(message: "Network offline")
		#expect(failedCustom.statusLabel == "Network offline")
	}

	@Test func metadataNormalizesDimensionsFormatAndByteCount() {
		let meta = HareImagePreviewMetadata(
			fileName: "  chart.png  ",
			mediaType: "image/png; charset=binary",
			pixelWidth: 1920,
			pixelHeight: 1080,
			byteCount: 245_600
		)
		#expect(meta.fileName == "chart.png")
		#expect(meta.shortFormatLabel == "PNG")
		#expect(meta.formattedDimensions == "1920 × 1080")
		#expect(meta.aspectRatio == CGFloat(1920) / CGFloat(1080))
		#expect(meta.formattedByteCount == "245.6 KB")

		let svg = HareImagePreviewMetadata(mediaType: "image/svg+xml", byteCount: 512)
		#expect(svg.shortFormatLabel == "SVG")
		#expect(svg.formattedByteCount == "512 B")

		let invalid = HareImagePreviewMetadata(
			fileName: "   ",
			mediaType: "   ",
			pixelWidth: 0,
			pixelHeight: 800,
			byteCount: -42
		)
		#expect(invalid.fileName == nil)
		#expect(invalid.mediaType == nil)
		#expect(invalid.shortFormatLabel == nil)
		#expect(invalid.pixelWidth == nil)
		#expect(invalid.pixelHeight == nil)
		#expect(invalid.formattedDimensions == nil)
		#expect(invalid.aspectRatio == nil)
		#expect(invalid.byteCount == 0)
		#expect(invalid.formattedByteCount == "0 B")
	}

	#if !os(watchOS) && !os(tvOS)
	@Test func metadataAndStateMapCleanlyToAIElementsSwift() {
		let meta = HareImagePreviewMetadata(
			fileName: "screenshot.jpeg",
			mediaType: "image/jpeg",
			pixelWidth: 1600,
			pixelHeight: 900,
			byteCount: 1_500_000
		)
		let bridged = meta.aiImageMetadata
		#expect(bridged.fileName == "screenshot.jpeg")
		#expect(bridged.shortFormatLabel == "JPEG")
		#expect(bridged.dimensions == AIImageDimensions(width: 1600, height: 900))
		#expect(bridged.overlayBadge == "JPEG · 16:9")
		#expect(bridged.byteCount == 1_500_000)

		#expect(HareImagePreviewState.loading(message: "Loading").aiImagePreviewState == .loading(progress: nil, message: "Loading"))
		#expect(HareImagePreviewState.ready.aiImagePreviewState == .ready)
		#expect(HareImagePreviewState.failed(message: "Timeout").aiImagePreviewState == .failed(message: "Timeout"))
	}
	#endif
}
