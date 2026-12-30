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
		var result: [TranscriptEntry] = []
		result.reserveCapacity(messages.count * 2)
		for message in messages {
			appendEntries(for: message, into: &result)
		}
		return result
	}

	private static func appendEntries(for message: UIMessage, into result: inout [TranscriptEntry]) {
		var index = 0
		func emit(_ kind: Kind, _ text: String) {
			result.append(
				TranscriptEntry(
					id: "\(message.id)-\(index)",
					role: message.role,
					kind: kind,
					text: text,
					startsMessage: index == 0
				)
			)
			index += 1
		}

		if message.id.hasPrefix(ChatSession.summaryPrefix) {
			emit(.activity(systemImage: "text.append"), "Earlier conversation, summarized")
		}
		for part in message.uiParts {
			switch part {
			case .text(let text, _):
				appendTextBlocks(text, emit: emit)
			case .stepStart:
				break
			case .reasoning(_, let streaming):
				emit(.activity(systemImage: "sparkles"), streaming ? "Thinking" : "Reasoning")
			case .tool(let tool):
				emit(.activity(systemImage: "wrench.and.screwdriver"), describe(tool))
			case .data("agent-progress", let data):
				emit(.activity(systemImage: "hourglass"), AgentProgress(data).text)
			case .data(let name, let data):
				emit(.activity(systemImage: "info.circle"), data["text"]?.string ?? data["message"]?.string ?? name)
			case .file(_, let mediaType, let filename):
				emit(.activity(systemImage: "doc"), filename ?? mediaType)
			case .source(let url, let title):
				emit(.activity(systemImage: "link"), title ?? url ?? "Source")
			case .unknown(let type, let raw):
				emit(
					.activity(systemImage: "questionmark.square.dashed"),
					"Unsupported content (\(type.isEmpty ? "untyped" : type)): \(raw.jsonString)"
				)
			}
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

	/// Streams paragraphs and fenced code blocks (capped at `codeLines`) without allocating a split-line array.
	private static func appendTextBlocks(_ text: String, emit: (Kind, String) -> Void) {
		guard !text.isEmpty else { return }
		var buffer = ""
		var lineCount = 0
		var hasNonWhitespace = false
		var fence: Substring?

		func flush(_ kind: Kind) {
			if hasNonWhitespace {
				emit(kind, buffer)
			}
			buffer.removeAll(keepingCapacity: true)
			lineCount = 0
			hasNonWhitespace = false
		}

		func appendLine(_ line: Substring) {
			if lineCount > 0 {
				buffer.append("\n")
			}
			buffer.append(contentsOf: line)
			lineCount += 1
			if !hasNonWhitespace, !line.allSatisfy(\.isWhitespace) {
				hasNonWhitespace = true
			}
		}

		var lineStart = text.startIndex
		while true {
			let newline = text[lineStart...].firstIndex(of: "\n")
			let lineEnd = newline ?? text.endIndex
			let line = text[lineStart..<lineEnd]
			let trimmed = line.drop { $0 == " " || $0 == "\t" }
			if let open = fence {
				if trimmed.hasPrefix(open) {
					flush(.code)
					fence = nil
				} else {
					appendLine(line)
					if lineCount == codeLines { flush(.code) }
				}
			} else if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
				flush(.text)
				fence = trimmed.prefix(3)
			} else if trimmed.isEmpty {
				flush(.text)
			} else {
				appendLine(line)
			}

			guard let newline else { break }
			lineStart = text.index(after: newline)
		}
		flush(fence == nil ? .text : .code)
	}
}
