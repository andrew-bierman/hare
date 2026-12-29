import HareUI
import SwiftUI

/// Native inline citation pill with a detail popover, matching AI Elements `InlineCitation`.
struct InlineCitationChip: View {
	let url: String?
	let title: String?
	@State private var isPresented = false

	private var hostLabel: String {
		guard let url, let parsed = URL(string: url), let host = parsed.host() else {
			return title ?? "Source"
		}
		return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
	}

	private var destination: URL? {
		guard let url else { return nil }
		return URL(string: url)
	}

	var body: some View {
		Button {
			isPresented.toggle()
		} label: {
			HareBadge(hostLabel, systemImage: "link", tone: .neutral)
		}
		.buttonStyle(.plain)
		.accessibilityLabel("Citation: \(title ?? hostLabel)")
		.accessibilityHint("Shows source link details")
		.help(title ?? hostLabel)
		.popover(isPresented: $isPresented) {
			VStack(alignment: .leading, spacing: HareSpacing.sm) {
				if let title, !title.isEmpty {
					Text(title)
						.font(HareTypography.subheadline.weight(.medium))
						.fixedSize(horizontal: false, vertical: true)
				}
				if let destination {
					Link(destination.absoluteString, destination: destination)
						.font(HareTypography.caption)
						.lineLimit(2)
						.accessibilityHint("Opens source link in browser")
				} else if let url {
					Text(url)
						.font(HareTypography.caption)
						.foregroundStyle(HareColors.secondaryLabel)
				}
			}
			.padding(HareSpacing.md)
			.frame(minWidth: 220, maxWidth: 320, alignment: .leading)
		}
	}
}
