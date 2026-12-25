import Foundation

/// One readable block of a thread, for screens that show a transcript without the chat's controls. Text is split
/// into paragraphs and short runs of code so each block fits a screen: on a TV the remote moves between blocks,
/// and a block taller than the screen could never be read to its end.
public struct TranscriptEntry: Identifiable, Hashable, Sendable {
	public enum Kind: Hashable, Sendable {
		/// Inline markdown.
		case text
		case code
		/// A tool call, notice, file or anything else that isn't the message's own words.
		case activity(systemImage: String)
	}

	public let id: String
	public let role: UIMessage.Role
	public let kind: Kind
	public let text: String
	/// Whether this is its message's first block, where the speaker's name goes.
	public let startsMessage: Bool

	/// The most lines of code in one block.
	static let codeLines = 12

	public static func entries(for messages: [UIMessage]) -> [TranscriptEntry] {
		messages.flatMap { message in
			blocks(of: message).enumerated().map { index, block in
				TranscriptEntry(
					id: "\(message.id)-\(index)", role: message.role, kind: block.kind, text: block.text,
					startsMessage: index == 0)
			}
		}
	}

	private typealias Block = (kind: Kind, text: String)

	private static func blocks(of message: UIMessage) -> [Block] {
		let summary: [Block] = message.id.hasPrefix(ChatSession.summaryPrefix)
			? [(.activity(systemImage: "text.append"), "Earlier conversation, summarized")] : []
		return summary + message.uiParts.flatMap(blocks(of:))
	}

	private static func blocks(of part: UIPart) -> [Block] {
		func activity(_ systemImage: String, _ text: String) -> [Block] { [(.activity(systemImage: systemImage), text)] }
		switch part {
		case .text(let text, _): return split(text)
		case .stepStart: return []
		case .reasoning(_, let streaming): return activity("sparkles", streaming ? "Thinking" : "Reasoning")
		case .tool(let tool): return activity("wrench.and.screwdriver", describe(tool))
		case .data("agent-progress", let data): return activity("hourglass", AgentProgress(data).text)
		case .data(let name, let data):
			return activity("info.circle", data["text"]?.string ?? data["message"]?.string ?? name)
		case .file(_, let mediaType, let filename): return activity("doc", filename ?? mediaType)
		case .source(let url, let title): return activity("link", title ?? url ?? "Source")
		case .unknown(let type, let raw):
			return activity("questionmark.square.dashed", "Unsupported content (\(type.isEmpty ? "untyped" : type)): \(raw.jsonString)")
		}
	}

	private static func describe(_ tool: UIPart.ToolPart) -> String {
		let name = UIPart.toolTitle(tool.name)
		return switch tool.state {
		case "approval-requested": "\(name) needs approval"
		case "output-denied": "\(name) was denied"
		case "output-error": "\(name) failed"
		case "output-available": "Used \(name)"
		default: "Using \(name)"
		}
	}

	/// Paragraphs, and fenced code in runs of at most `codeLines`.
	private static func split(_ text: String) -> [Block] {
		var blocks: [Block] = []
		var lines: [Substring] = []
		var fence: Substring?

		func flush(_ kind: Kind) {
			let block = lines.joined(separator: "\n")
			if !block.allSatisfy(\.isWhitespace) { blocks.append((kind, block)) }
			lines = []
		}

		for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
			let trimmed = line.drop { $0 == " " || $0 == "\t" }
			if let open = fence {
				if trimmed.hasPrefix(open) {
					flush(.code)
					fence = nil
				} else {
					lines.append(line)
					if lines.count == codeLines { flush(.code) }
				}
			} else if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
				flush(.text)
				fence = trimmed.prefix(3)
			} else if trimmed.isEmpty {
				flush(.text)
			} else {
				lines.append(line)
			}
		}
		flush(fence == nil ? .text : .code)
		return blocks
	}
}
