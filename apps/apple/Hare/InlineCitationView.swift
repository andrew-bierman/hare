import HareUI
import SwiftUI

/// Native inline citation pill with a detail popover, copy & open actions, matching AI Elements `InlineCitation`.
struct InlineCitationChip: View, Equatable {
	let url: String?
	let title: String?
	@Environment(\.openURL) private var openURL
	@State private var isPresented = false
	@State private var copyFeedbackCount = 0

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.url == rhs.url && lhs.title == rhs.title
	}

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

	private var httpDestination: URL? {
		guard let destination,
			let scheme = destination.scheme?.lowercased(),
			scheme == "http" || scheme == "https",
			let host = destination.host(),
			!host.isEmpty
		else { return nil }
		return destination
	}

	var body: some View {
		if let httpDestination {
			let resolvedTitle = title.flatMap { $0.isEmpty ? nil : $0 } ?? hostLabel
			HareAIInlineCitation(
				number: 1,
				title: resolvedTitle,
				url: httpDestination,
				snippet: httpDestination.absoluteString,
				onOpen: { openURL($0) }
			)
			.equatable()
		} else {
			fallbackBadge
		}
	}

	private var fallbackBadge: some View {
		Button {
			isPresented.toggle()
		} label: {
			HareBadge(hostLabel, systemImage: "link", tone: .neutral)
		}
		.buttonStyle(.plain)
		.hareSensoryFeedback(.selection, trigger: isPresented)
		.hareSensoryFeedback(.success, trigger: copyFeedbackCount)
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
						.lineLimit(2)
				}
				if destination != nil || url != nil {
					HStack(spacing: HareSpacing.sm) {
						if let destination {
							Button("Open", systemImage: "safari") {
								openURL(destination)
								isPresented = false
							}
							.buttonStyle(.bordered)
							.controlSize(.small)
						}
						if let url {
							Button("Copy Link", systemImage: "doc.on.doc") {
								Pasteboard.copy(url)
								copyFeedbackCount += 1
							}
							.buttonStyle(.bordered)
							.controlSize(.small)
						}
					}
				}
			}
			.padding(HareSpacing.md)
			.frame(minWidth: 220, maxWidth: 320, alignment: .leading)
		}
	}
}
