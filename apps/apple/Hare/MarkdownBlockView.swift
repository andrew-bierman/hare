import HareUI
import SwiftUI

/// Renders markdown with block-level structure (fenced code blocks, headings, lists, blockquotes,
/// and paragraphs) using stock SwiftUI views.
struct MarkdownBlockView: View {
	let text: String

	var body: some View {
		let blocks = MarkdownRenderCache.blocks(for: text, parse: Self.parse)
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			ForEach(blocks) { block in
				switch block.kind {
				case .paragraph(let content):
					let attributed = Self.inlineMarkdown(content)
					Text(attributed)
						.textSelection(.enabled)
						.fixedSize(horizontal: false, vertical: true)
						.accessibilityLabel(String(attributed.characters))
				case .heading(let level, let content):
					Text(Self.inlineMarkdown(content))
						.font(Self.headingFont(for: level))
						.textSelection(.enabled)
						.fixedSize(horizontal: false, vertical: true)
						.padding(.top, level <= 2 ? HareSpacing.xs : HareSpacing.xxs)
						.accessibilityAddTraits(.isHeader)
				case .codeBlock(let language, let code):
					CodeBlockView(language: language, code: code)
				case .blockquote(let content):
					HStack(alignment: .top, spacing: HareSpacing.sm) {
						RoundedRectangle(cornerRadius: 1.5)
							.fill(.tertiary)
							.frame(width: 3)
							.accessibilityHidden(true)
						Text(Self.inlineMarkdown(content))
							.foregroundStyle(HareColors.secondaryLabel)
							.textSelection(.enabled)
							.fixedSize(horizontal: false, vertical: true)
					}
					.padding(.vertical, HareSpacing.xxs)
				case .listItem(let marker, let content):
					HStack(alignment: .firstTextBaseline, spacing: HareSpacing.xs) {
						Text(marker)
							.foregroundStyle(HareColors.secondaryLabel)
							.monospacedDigit()
						Text(Self.inlineMarkdown(content))
							.textSelection(.enabled)
							.fixedSize(horizontal: false, vertical: true)
					}
				case .taskItem(let checked, let content):
					HStack(alignment: .firstTextBaseline, spacing: HareSpacing.xs) {
						Image(systemName: checked ? "checkmark.square.fill" : "square")
							.foregroundStyle(checked ? HareColors.accent : HareColors.secondaryLabel)
							.accessibilityLabel(checked ? "Completed" : "Incomplete")
						Text(Self.inlineMarkdown(content))
							.foregroundStyle(checked ? HareColors.secondaryLabel : HareColors.label)
							.strikethrough(checked)
							.textSelection(.enabled)
							.fixedSize(horizontal: false, vertical: true)
					}
				case .thematicBreak:
					Divider()
						.padding(.vertical, HareSpacing.xs)
				}
			}
		}
	}

	private static func headingFont(for level: Int) -> Font {
		switch level {
		case 1: HareTypography.title3.bold()
		case 2: HareTypography.headline
		default: HareTypography.subheadline.bold()
		}
	}

	private static func inlineMarkdown(_ source: String) -> AttributedString {
		MarkdownRenderCache.inlineMarkdown(source) { raw in
			(try? AttributedString(
				markdown: raw,
				options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
			)) ?? AttributedString(raw)
		}
	}
}

/// Bounded `@MainActor` caches for parsed markdown blocks and inline `AttributedString` spans
/// so streaming updates and list/scroll re-evaluations reuse completed blocks in O(1).
@MainActor
private enum MarkdownRenderCache {
	private final class BlocksBox: NSObject {
		let blocks: [MarkdownBlock]
		init(_ blocks: [MarkdownBlock]) { self.blocks = blocks }
	}

	private final class AttributedBox: NSObject {
		let attributed: AttributedString
		init(_ attributed: AttributedString) { self.attributed = attributed }
	}

	private static let blocksCache: NSCache<NSString, BlocksBox> = {
		let cache = NSCache<NSString, BlocksBox>()
		cache.countLimit = 256
		return cache
	}()

	private static let inlineCache: NSCache<NSString, AttributedBox> = {
		let cache = NSCache<NSString, AttributedBox>()
		cache.countLimit = 1024
		return cache
	}()

	static func blocks(for text: String, parse: (String) -> [MarkdownBlock]) -> [MarkdownBlock] {
		let key = text as NSString
		if let cached = blocksCache.object(forKey: key) {
			return cached.blocks
		}
		let parsed = parse(text)
		blocksCache.setObject(BlocksBox(parsed), forKey: key)
		return parsed
	}

	static func inlineMarkdown(_ source: String, build: (String) -> AttributedString) -> AttributedString {
		let key = source as NSString
		if let cached = inlineCache.object(forKey: key) {
			return cached.attributed
		}
		let built = build(source)
		inlineCache.setObject(AttributedBox(built), forKey: key)
		return built
	}
}

private struct CodeBlockView: View {
	let language: String?
	let code: String
	@State private var copied = false

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack {
				if let language, !language.isEmpty {
					Text(language)
						.font(HareTypography.caption.monospaced())
						.foregroundStyle(.secondary)
				}
				Spacer(minLength: 0)
				if !code.isEmpty {
					Button {
						Pasteboard.copy(code)
						copied = true
					} label: {
						Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
							.font(HareTypography.caption)
					}
					.buttonStyle(.borderless)
					.foregroundStyle(.secondary)
					.accessibilityHint("Copies the code block to the clipboard")
					.task(id: copied) {
						guard copied else { return }
						try? await ContinuousClock().sleep(for: .seconds(1.5))
						if !Task.isCancelled { copied = false }
					}
				}
			}
			ScrollView(.horizontal, showsIndicators: false) {
				Text(code)
					.font(HareTypography.callout.monospaced())
					.textSelection(.enabled)
					.frame(maxWidth: .infinity, alignment: .leading)
			}
		}
		.padding(HareSpacing.sm)
		.hareSurface(.ultraThin, cornerRadius: HareRadius.md)
		.hareSensoryFeedback(.success, trigger: copied)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.4))
		)
	}
}

private struct MarkdownBlock: Identifiable {
	enum Kind {
		case paragraph(String)
		case heading(level: Int, String)
		case codeBlock(language: String?, String)
		case blockquote(String)
		case listItem(marker: String, String)
		case taskItem(checked: Bool, String)
		case thematicBreak
	}

	let id: String
	let kind: Kind
}

extension MarkdownBlockView {
	fileprivate static func parse(_ text: String) -> [MarkdownBlock] {
		let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
		var blocks: [MarkdownBlock] = []
		var seenIDs: [String: Int] = [:]
		var index = 0

		func appendBlock(_ kind: MarkdownBlock.Kind, tag: String) {
			// Identity comes from the block's content, not its position, so streaming an earlier
			// block keeps each view (and a copied code block's state) attached to the same block.
			let key = "\(tag)-\(stableHash(contentKey(for: kind)))"
			let occurrence = seenIDs[key, default: 0]
			seenIDs[key] = occurrence + 1
			let id = occurrence == 0 ? key : "\(key)-\(occurrence)"
			blocks.append(MarkdownBlock(id: id, kind: kind))
		}

		while index < lines.count {
			let line = lines[index]
			let trimmed = line.trimmingCharacters(in: .whitespaces)

			if trimmed.isEmpty {
				index += 1
				continue
			}

			// Fenced code block (including unclosed fences while streaming).
			if trimmed.hasPrefix("```") {
				let language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
				var codeLines: [String] = []
				index += 1
				while index < lines.count {
					if lines[index].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
						index += 1
						break
					}
					codeLines.append(lines[index])
					index += 1
				}
				appendBlock(.codeBlock(language: language.isEmpty ? nil : language, codeLines.joined(separator: "\n")), tag: "code")
				continue
			}

			// ATX heading (# through ######).
			if let heading = parseHeading(trimmed) {
				appendBlock(.heading(level: heading.level, heading.text), tag: "h\(heading.level)")
				index += 1
				continue
			}

			// Blockquote (> ...), grouping consecutive quote lines.
			if trimmed.hasPrefix(">") {
				var quoteLines: [String] = []
				while index < lines.count {
					let candidate = lines[index].trimmingCharacters(in: .whitespaces)
					guard candidate.hasPrefix(">") else { break }
					var content = String(candidate.dropFirst())
					if content.hasPrefix(" ") { content.removeFirst() }
					quoteLines.append(content)
					index += 1
				}
				appendBlock(.blockquote(quoteLines.joined(separator: "\n")), tag: "quote")
				continue
			}

			// Thematic break (---, ***, ___).
			if isThematicBreak(trimmed) {
				appendBlock(.thematicBreak, tag: "hr")
				index += 1
				continue
			}

			// Task list item (- [ ] / - [x]).
			if let task = parseTaskItem(trimmed) {
				appendBlock(.taskItem(checked: task.checked, task.text), tag: "task")
				index += 1
				continue
			}

			// Unordered or ordered list item.
			if let item = parseListItem(trimmed) {
				appendBlock(.listItem(marker: item.marker, item.text), tag: "list")
				index += 1
				continue
			}

			// Paragraph: collect until blank line or next block construct.
			var paragraphLines: [String] = []
			while index < lines.count {
				let candidate = lines[index]
				let candidateTrimmed = candidate.trimmingCharacters(in: .whitespaces)
				if candidateTrimmed.isEmpty
					|| candidateTrimmed.hasPrefix("```")
					|| candidateTrimmed.hasPrefix(">")
					|| isThematicBreak(candidateTrimmed)
					|| parseHeading(candidateTrimmed) != nil
					|| parseTaskItem(candidateTrimmed) != nil
					|| parseListItem(candidateTrimmed) != nil
				{
					break
				}
				paragraphLines.append(candidate)
				index += 1
			}
			appendBlock(.paragraph(paragraphLines.joined(separator: "\n")), tag: "p")
		}

		return blocks
	}

	private static func contentKey(for kind: MarkdownBlock.Kind) -> String {
		switch kind {
		case .paragraph(let content): "p:\(content)"
		case .heading(let level, let content): "h\(level):\(content)"
		case .codeBlock(let language, let code): "code:\(language ?? ""):\(code)"
		case .blockquote(let content): "quote:\(content)"
		case .listItem(let marker, let content): "list:\(marker):\(content)"
		case .taskItem(let checked, let content): "task:\(checked):\(content)"
		case .thematicBreak: "hr"
		}
	}

	/// Deterministic FNV-1a hash so block identity is stable across parses and launches.
	private static func stableHash(_ value: String) -> String {
		var hash: UInt64 = 0xcbf2_9ce4_8422_2325
		for byte in value.utf8 {
			hash ^= UInt64(byte)
			hash = hash &* 0x0000_0100_0000_01b3
		}
		return String(hash, radix: 16)
	}

	private static func parseHeading(_ line: String) -> (level: Int, text: String)? {
		let hashes = line.prefix(while: { $0 == "#" })
		guard (1...6).contains(hashes.count) else { return nil }
		let rest = line.dropFirst(hashes.count)
		guard rest.first == " " else { return nil }
		return (hashes.count, String(rest.dropFirst()).trimmingCharacters(in: .whitespaces))
	}

	private static func isThematicBreak(_ line: String) -> Bool {
		let compact = line.filter { !$0.isWhitespace }
		guard compact.count >= 3, let marker = compact.first, marker == "-" || marker == "*" || marker == "_" else {
			return false
		}
		return compact.allSatisfy { $0 == marker }
	}

	private static func parseTaskItem(_ line: String) -> (checked: Bool, text: String)? {
		if line.hasPrefix("- [ ] ") || line.hasPrefix("* [ ] ") || line.hasPrefix("+ [ ] ") {
			return (false, String(line.dropFirst(6)))
		}
		if line.hasPrefix("- [x] ") || line.hasPrefix("- [X] ")
			|| line.hasPrefix("* [x] ") || line.hasPrefix("* [X] ")
			|| line.hasPrefix("+ [x] ") || line.hasPrefix("+ [X] ")
		{
			return (true, String(line.dropFirst(6)))
		}
		return nil
	}

	private static func parseListItem(_ line: String) -> (marker: String, text: String)? {
		if line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("+ ") {
			return ("•", String(line.dropFirst(2)))
		}
		if let match = line.wholeMatch(of: /^(\d+)\.\s+(.*)$/) {
			return ("\(match.1).", String(match.2))
		}
		return nil
	}
}
