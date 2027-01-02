import HareKit
import HareUI
import ImageIO
import QuickLook
import SwiftUI
import UniformTypeIdentifiers
#if canImport(UIKit)
	import UIKit
#elseif canImport(AppKit)
	import AppKit
#endif

/// Platform helpers for picking, normalizing, previewing, and rendering chat attachments on iOS and macOS.
enum AttachmentPlatformHelper {
	/// Supported UTTypes for `.fileImporter`, matching Hare's server MIME allowlist.
	static func supportedContentTypes() -> [UTType] {
		var types: [UTType] = [
			.png, .jpeg, .webP, .gif, .heic,
			.pdf,
			.plainText, .utf8PlainText, .json, .commaSeparatedText, .tabSeparatedText,
			.xml, .yaml, .sourceCode, .html,
			.mp3, .wav, .mpeg4Audio, .audio,
		]
		for ext in ["md", "markdown", "jsonl", "ndjson", "toml", "sql", "ts", "tsx", "rs", "go", "swift", "py", "sh", "log"] {
			if let type = UTType(filenameExtension: ext) {
				types.append(type)
			}
		}
		return types
	}

	/// Normalizes picked photo data. Raster types supported by vision models pass through untouched;
	/// HEIC/HEIF/other Apple image formats are transcoded to JPEG via ImageIO so all models & web can display them.
	nonisolated static func normalizePickedImage(
		data: Data, suggestedFilename: String?, contentType: UTType?
	) -> (filename: String, mediaType: String, data: Data)? {
		let declared = contentType?.preferredMIMEType
		if let resolved = AttachmentLimits.resolveMediaType(filename: suggestedFilename, declaredMediaType: declared),
			resolved.hasPrefix("image/")
		{
			let name = AttachmentLimits.sanitizeFilename(suggestedFilename, mediaType: resolved)
			return (name, resolved, data)
		}
		// Transcode HEIC/HEIF/TIFF/etc. into JPEG via ImageIO.
		guard let source = CGImageSourceCreateWithData(data as CFData, nil),
			let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil)
		else { return nil }
		let mutable = NSMutableData()
		guard let dest = CGImageDestinationCreateWithData(mutable, UTType.jpeg.identifier as CFString, 1, nil) else {
			return nil
		}
		let options: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.88]
		CGImageDestinationAddImage(dest, cgImage, options as CFDictionary)
		guard CGImageDestinationFinalize(dest) else { return nil }
		let baseName = suggestedFilename.map { URL(fileURLWithPath: $0).deletingPathExtension().lastPathComponent }
		let filename = AttachmentLimits.sanitizeFilename(
			(baseName?.isEmpty == false ? "\(baseName!).jpg" : "photo.jpg"),
			mediaType: "image/jpeg"
		)
		return (filename, "image/jpeg", mutable as Data)
	}

	/// Decodes a downscaled, EXIF-oriented `CGImage` off the main thread via ImageIO so staging or
	/// scrolling multi-megapixel photos never stalls keystrokes or scroll frame pacing.
	nonisolated static func thumbnailCGImage(from data: Data, maxPixelSize: Int) -> CGImage? {
		guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
		let options: [CFString: Any] = [
			kCGImageSourceCreateThumbnailFromImageAlways: true,
			kCGImageSourceCreateThumbnailWithTransform: true,
			kCGImageSourceShouldCacheImmediately: true,
			kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixelSize),
		]
		return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
	}

	static func swiftUIImage(from data: Data) -> Image? {
		#if canImport(UIKit)
			guard let uiImage = UIImage(data: data) else { return nil }
			return Image(uiImage: uiImage)
		#elseif canImport(AppKit)
			guard let nsImage = NSImage(data: data) else { return nil }
			return Image(nsImage: nsImage)
		#else
			return nil
		#endif
	}

	static func writePreviewFile(data: Data, filename: String?, mediaType: String) throws -> URL {
		let safeName = AttachmentLimits.sanitizeFilename(filename, mediaType: mediaType)
		let dir = FileManager.default.temporaryDirectory
			.appending(path: "hare-attachments", directoryHint: .isDirectory)
			.appending(path: UUID().uuidString, directoryHint: .isDirectory)
		try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		let target = dir.appending(path: safeName)
		try data.write(to: target, options: .atomic)
		return target
	}

	static func systemImage(for mediaType: String, filename: String?) -> String {
		let lowerType = AttachmentLimits.normalizeMediaType(mediaType)
		let lowerName = (filename ?? "").lowercased()
		if lowerType.hasPrefix("image/") { return "photo" }
		if lowerType.hasPrefix("video/") { return "film" }
		if lowerType.hasPrefix("audio/") { return "waveform" }
		if lowerType == "application/pdf" || lowerName.hasSuffix(".pdf") { return "doc.richtext" }
		if lowerType == "text/csv" || lowerType == "text/tab-separated-values"
			|| lowerName.hasSuffix(".csv") || lowerName.hasSuffix(".tsv")
		{
			return "tablecells"
		}
		if lowerType.contains("json") || lowerType.contains("javascript") || lowerType.contains("typescript")
			|| lowerType.contains("xml") || lowerType.contains("yaml") || lowerType.contains("sql")
			|| lowerType.hasPrefix("text/x-")
		{
			return "chevron.left.forwardslash.chevron.right"
		}
		if lowerType.hasPrefix("text/") || lowerType.contains("document") { return "doc.text" }
		return "paperclip"
	}
}

/// Bounded `@MainActor` cache of decoded SwiftUI attachment thumbnails keyed by pending UUID or remote URL.
@MainActor
private enum AttachmentImageCache {
	private final class ImageBox: NSObject {
		let image: Image
		init(_ image: Image) { self.image = image }
	}

	private static let cache: NSCache<NSString, ImageBox> = {
		let cache = NSCache<NSString, ImageBox>()
		cache.countLimit = 128
		return cache
	}()

	static func image(forKey key: String) -> Image? {
		cache.object(forKey: key as NSString)?.image
	}

	static func insert(_ image: Image, forKey key: String) {
		cache.setObject(ImageBox(image), forKey: key as NSString)
	}

	static func pendingThumbnail(for item: PendingAttachment) -> Image? {
		let key = "pending:\(item.id.uuidString)"
		if let cached = image(forKey: key) {
			return cached
		}
		let built: Image?
		if let cgImage = AttachmentPlatformHelper.thumbnailCGImage(from: item.data, maxPixelSize: 96) {
			built = Image(decorative: cgImage, scale: 1.0)
		} else {
			built = AttachmentPlatformHelper.swiftUIImage(from: item.data)
		}
		if let built {
			insert(built, forKey: key)
		}
		return built
	}
}

/// Staged attachment chips rendered inside the chat composer before sending.
struct PendingAttachmentStrip: View, Equatable {
	let attachments: [PendingAttachment]
	let disabled: Bool
	let onRemove: (UUID) -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.attachments == rhs.attachments && lhs.disabled == rhs.disabled
	}

	var body: some View {
		ScrollView(.horizontal, showsIndicators: false) {
			HareGlassContainer(spacing: HareSpacing.sm) {
				HStack(spacing: HareSpacing.sm) {
					ForEach(attachments) { item in
						HStack(spacing: HareSpacing.xs) {
							if item.isImage, let preview = AttachmentImageCache.pendingThumbnail(for: item) {
								preview
									.resizable()
									.scaledToFill()
									.frame(width: 28, height: 28)
									.clipShape(RoundedRectangle(cornerRadius: HareRadius.sm, style: .continuous))
							} else {
								Image(systemName: AttachmentPlatformHelper.systemImage(for: item.mediaType, filename: item.filename))
									.font(HareTypography.caption)
									.foregroundStyle(.secondary)
									.frame(width: 24, height: 24)
							}

							VStack(alignment: .leading, spacing: 1) {
								Text(item.filename)
									.font(HareTypography.caption.weight(.medium))
									.lineLimit(1)
								Text(AttachmentLimits.formatSize(item.size))
									.font(.caption2)
									.foregroundStyle(.secondary)
									.lineLimit(1)
							}
							.frame(maxWidth: 140, alignment: .leading)

							Button {
								onRemove(item.id)
							} label: {
								Image(systemName: "xmark.circle.fill")
									.font(HareTypography.caption)
									.foregroundStyle(.secondary)
							}
							.buttonStyle(.plain)
							.disabled(disabled)
							.accessibilityLabel("Remove \(item.filename)")
							.accessibilityHint("Removes \(item.filename) from the draft")
						}
						.padding(.horizontal, HareSpacing.sm)
						.padding(.vertical, HareSpacing.xs)
						.hareSurface(.thin, cornerRadius: HareRadius.md)
						.overlay(
							RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
								.strokeBorder(HareColors.separator.opacity(0.4))
						)
					}
				}
			}
			.padding(.horizontal, HareSpacing.xxs)
		}
	}
}

/// Native attachment card & image thumbnail for `UIPart.file`.
/// Fetches Hare-hosted files through `AppModel.downloadAttachment` (with Bearer auth) and opens previews via QuickLook.
struct AttachmentPillView: View, Equatable {
	let url: String
	let mediaType: String
	let filename: String?

	@Environment(AppModel.self) private var model
	@State private var isVisible = false
	@State private var previewImage: Image?
	@State private var imageLoadFailed = false
	@State private var isOpening = false
	@State private var previewURL: URL?
	@State private var openError: String?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.url == rhs.url && lhs.mediaType == rhs.mediaType && lhs.filename == rhs.filename
	}

	private var isImage: Bool {
		AttachmentLimits.normalizeMediaType(mediaType).hasPrefix("image/")
	}

	private var label: String {
		if let filename, !filename.isEmpty { return filename }
		if isImage { return "Image" }
		if mediaType.hasPrefix("video/") { return "Video" }
		if mediaType.hasPrefix("audio/") { return "Audio" }
		if mediaType == "application/pdf" { return "PDF Document" }
		if mediaType.hasPrefix("text/") || mediaType.contains("document") { return "Document" }
		return "Attachment"
	}

	private var systemImage: String {
		AttachmentPlatformHelper.systemImage(for: mediaType, filename: filename)
	}

	var body: some View {
		Group {
			if isImage {
				imageCard
			} else {
				fileCard
			}
		}
		.quickLookPreview($previewURL)
		.alert("Could Not Open Attachment", isPresented: Binding(
			get: { openError != nil },
			set: { if !$0 { openError = nil } }
		)) {
			Button("OK", role: .cancel) { openError = nil }
		} message: {
			Text(openError ?? "")
		}
		// Chat rows are never lazy, so an image waits until it is on screen, and one that failed tries again then.
		.onScrollVisibilityChange(threshold: 0.1) { isVisible = $0 }
		.task(id: isVisible ? url : nil) {
			guard isImage, isVisible, previewImage == nil else { return }
			if let cached = AttachmentImageCache.image(forKey: url) {
				previewImage = cached
				imageLoadFailed = false
				return
			}
			do {
				let (data, _) = try await model.downloadAttachment(urlString: url)
				guard !Task.isCancelled else { return }
				let cgImage = await Task.detached(priority: .userInitiated) {
					AttachmentPlatformHelper.thumbnailCGImage(from: data, maxPixelSize: 560)
				}.value
				guard !Task.isCancelled else { return }
				if let cgImage {
					let rendered = Image(decorative: cgImage, scale: 1.0)
					AttachmentImageCache.insert(rendered, forKey: url)
					previewImage = rendered
					imageLoadFailed = false
				} else if let fallback = AttachmentPlatformHelper.swiftUIImage(from: data) {
					AttachmentImageCache.insert(fallback, forKey: url)
					previewImage = fallback
					imageLoadFailed = false
				} else {
					imageLoadFailed = true
				}
			} catch {
				if !Task.isCancelled {
					imageLoadFailed = true
				}
			}
		}
	}

	private var imageCard: some View {
		Button {
			Task { await openInQuickLook() }
		} label: {
			VStack(alignment: .leading, spacing: 0) {
				if let preview = previewImage ?? AttachmentImageCache.image(forKey: url) {
					preview
						.resizable()
						.scaledToFit()
						.frame(maxWidth: 260, maxHeight: 200)
						.clipped()
				} else if imageLoadFailed {
					Label(label, systemImage: "photo")
						.font(HareTypography.caption)
						.foregroundStyle(.secondary)
						.padding(.horizontal, HareSpacing.lg)
						.padding(.vertical, 28)
						.frame(minWidth: 160, minHeight: 88)
				} else {
					ProgressView()
						.frame(width: 180, height: 100)
				}

				HStack(spacing: HareSpacing.xs) {
					Text(label)
						.font(HareTypography.caption.weight(.medium))
						.lineLimit(1)
					Spacer(minLength: HareSpacing.xs)
					if isOpening {
						ProgressView().controlSize(.mini)
					} else {
						Image(systemName: "arrow.up.left.and.arrow.down.right")
							.font(HareTypography.caption2)
							.foregroundStyle(.secondary)
							.accessibilityHidden(true)
					}
				}
				.padding(.horizontal, HareSpacing.sm)
				.padding(.vertical, HareSpacing.xs)
				.background(.background.secondary)
			}
			.clipShape(RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous))
			.overlay(
				RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous)
					.strokeBorder(HareColors.separator.opacity(0.4))
			)
		}
		.buttonStyle(.plain)
		.accessibilityLabel("\(label), image")
		.accessibilityHint("Opens image attachment in Quick Look")
	}

	private var fileCard: some View {
		Button {
			Task { await openInQuickLook() }
		} label: {
			HStack(spacing: HareSpacing.sm) {
				Image(systemName: systemImage)
					.font(HareTypography.body)
					.foregroundStyle(.secondary)
					.frame(width: 22, height: 22)
					.accessibilityHidden(true)

				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					Text(label)
						.font(HareTypography.caption.weight(.medium))
						.lineLimit(1)
					Text(mediaType)
						.font(HareTypography.caption2)
						.foregroundStyle(.secondary)
						.lineLimit(1)
				}

				Spacer(minLength: HareSpacing.xs)

				if isOpening {
					ProgressView().controlSize(.mini)
				} else {
					Image(systemName: "arrow.down.circle")
						.font(HareTypography.callout)
						.foregroundStyle(.secondary)
						.accessibilityHidden(true)
				}
			}
			.padding(.horizontal, HareSpacing.sm)
			.padding(.vertical, HareSpacing.xs)
			.frame(maxWidth: 280, alignment: .leading)
			.hareSurface(.regular, cornerRadius: HareRadius.md)
			.overlay(
				RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
					.strokeBorder(HareColors.separator.opacity(0.35))
			)
		}
		.buttonStyle(.plain)
		.disabled(isOpening)
		.accessibilityLabel("\(label), \(mediaType)")
		.accessibilityHint("Opens attachment in Quick Look")
	}

	private func openInQuickLook() async {
		guard !isOpening else { return }
		isOpening = true
		defer { isOpening = false }
		do {
			let (data, _) = try await model.downloadAttachment(urlString: url)
			previewURL = try AttachmentPlatformHelper.writePreviewFile(
				data: data, filename: filename, mediaType: mediaType)
		} catch {
			openError = error.localizedDescription
		}
	}
}
