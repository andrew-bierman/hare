import SwiftUI

/// Native attachment pill for `UIPart.file`, matching AI Elements `Attachments` (`variant="inline"`).
struct AttachmentPillView: View {
	let url: String
	let mediaType: String
	let filename: String?

	private var label: String {
		if let filename, !filename.isEmpty { return filename }
		if mediaType.hasPrefix("image/") { return "Image" }
		if mediaType.hasPrefix("video/") { return "Video" }
		if mediaType.hasPrefix("audio/") { return "Audio" }
		if mediaType.hasPrefix("text/") || mediaType.contains("pdf") || mediaType.contains("document") {
			return "Document"
		}
		return "Attachment"
	}

	private var systemImage: String {
		if mediaType.hasPrefix("image/") { return "photo" }
		if mediaType.hasPrefix("video/") { return "film" }
		if mediaType.hasPrefix("audio/") { return "waveform" }
		if mediaType.hasPrefix("text/") || mediaType.contains("pdf") || mediaType.contains("document") {
			return "doc.text"
		}
		return "paperclip"
	}

	private var remoteURL: URL? {
		guard !url.hasPrefix("data:") else { return nil }
		return URL(string: url)
	}

	var body: some View {
		Group {
			if let remoteURL {
				Link(destination: remoteURL) {
					pillContent
				}
				.buttonStyle(.plain)
			} else {
				pillContent
			}
		}
		.accessibilityLabel("\(label), \(mediaType)")
	}

	private var pillContent: some View {
		HStack(spacing: 8) {
			if mediaType.hasPrefix("image/"), let remoteURL {
				AsyncImage(url: remoteURL) { phase in
					switch phase {
					case .success(let image):
						image
							.resizable()
							.scaledToFill()
					default:
						Image(systemName: systemImage)
							.font(.caption)
							.foregroundStyle(.secondary)
					}
				}
				.frame(width: 22, height: 22)
				.clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
			} else {
				Image(systemName: systemImage)
					.font(.caption)
					.foregroundStyle(.secondary)
					.frame(width: 20, height: 20)
			}

			VStack(alignment: .leading, spacing: 1) {
				Text(label)
					.font(.caption.weight(.medium))
					.lineLimit(1)
				Text(mediaType)
					.font(.caption2)
					.foregroundStyle(.secondary)
					.lineLimit(1)
			}
		}
		.padding(.horizontal, 10)
		.padding(.vertical, 6)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 10, style: .continuous)
				.strokeBorder(.separator.opacity(0.35))
		)
	}
}
