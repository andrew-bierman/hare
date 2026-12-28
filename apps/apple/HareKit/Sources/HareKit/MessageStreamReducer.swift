import Foundation

/// Builds the assistant message a stream of AI SDK `UIMessageChunk`s describes: a port of `ai`'s
/// `processUIMessageStream` (7.1), so the app shows what the web chat shows. `ProtocolFixtureTests` replays
/// recorded streams and compares the result with what the TypeScript reducer built from the same frames.
public struct MessageStreamReducer: Sendable {
	public private(set) var message: UIMessage
	/// The stream's `finish` reason, when it sent one.
	public private(set) var finishReason: String?
	/// The text of an `error` chunk.
	public private(set) var errorText: String?

	private var activeText: [String: Int] = [:]
	private var activeReasoning: [String: Int] = [:]
	private var partialToolCalls: [String: PartialToolCall] = [:]

	private struct PartialToolCall: Sendable {
		var text: String
		var toolName: String
		var dynamic: Bool
		var inputEncoding: JSONValue?
		var title: JSONValue?
		var toolMetadata: JSONValue?
	}

	public init(messageId: String = "") {
		message = UIMessage(id: messageId, role: .assistant, parts: [])
	}

	/// Continues `message`, as the AI SDK does for a continuation turn (after a tool approval, say): new
	/// chunks extend the last assistant message instead of starting another.
	public init(continuing message: UIMessage) {
		self.message = message
	}

	/// Applies one chunk. Chunks it doesn't know are ignored, as the AI SDK does; a chunk that refers to a
	/// part that never started is skipped rather than failing the stream.
	public mutating func apply(_ chunk: JSONValue) {
		guard let type = chunk["type"]?.string else { return }
		let id = chunk["id"]?.string ?? ""
		switch type {
		case "start":
			if let messageId = chunk["messageId"]?.string { message.id = messageId }
			mergeMetadata(chunk["messageMetadata"])
		case "finish":
			if let reason = chunk["finishReason"]?.string { finishReason = reason }
			mergeMetadata(chunk["messageMetadata"])
		case "message-metadata":
			mergeMetadata(chunk["messageMetadata"])
		case "error":
			errorText = chunk["errorText"]?.string
		case "start-step":
			message.parts.append(["type": "step-start"])
		case "finish-step":
			break
		case "reset-step":
			activeText = [:]
			activeReasoning = [:]
			partialToolCalls = [:]
			message.parts.removeLast(currentStepRange.count)
		case "text-start", "reasoning-start":
			let kind = type == "text-start" ? "text" : "reasoning"
			var part: JSONValue = ["type": .string(kind), "text": "", "state": "streaming"]
			if kind == "reasoning" { part["id"] = .string(id) }
			part["providerMetadata"] = chunk["providerMetadata"]
			if kind == "text" { activeText[id] = message.parts.count } else { activeReasoning[id] = message.parts.count }
			message.parts.append(part)
		case "text-delta", "reasoning-delta":
			guard let index = type == "text-delta" ? activeText[id] : activeReasoning[id] else { return }
			message.parts[index]["text"] = .string((message.parts[index]["text"]?.string ?? "") + (chunk["delta"]?.string ?? ""))
			if let metadata = chunk["providerMetadata"] { message.parts[index]["providerMetadata"] = metadata }
		case "text-end", "reasoning-end":
			let isText = type == "text-end"
			guard let index = isText ? activeText[id] : activeReasoning[id] else { return }
			message.parts[index]["state"] = "done"
			if isText, let citations = chunk["citations"] { message.parts[index]["citations"] = citations }
			if let metadata = chunk["providerMetadata"] { message.parts[index]["providerMetadata"] = metadata }
			if isText { activeText[id] = nil } else { activeReasoning[id] = nil }
		case "custom":
			var part: JSONValue = ["type": "custom"]
			part["kind"] = chunk["kind"]
			part["providerMetadata"] = chunk["providerMetadata"]
			message.parts.append(part)
		case "file", "reasoning-file":
			var part: JSONValue = ["type": .string(type)]
			part["mediaType"] = chunk["mediaType"]
			part["url"] = chunk["url"]
			if type == "file" { part["filename"] = chunk["filename"] }
			part["providerMetadata"] = chunk["providerMetadata"]
			message.parts.append(part)
		case "source-url", "source-document":
			var part: JSONValue = ["type": .string(type)]
			let keys = type == "source-url"
				? ["sourceId", "url", "title", "providerMetadata"]
				: ["sourceId", "mediaType", "title", "filename", "providerMetadata"]
			for key in keys { part[key] = chunk[key] }
			message.parts.append(part)
		case "steering-message":
			var part: JSONValue = ["type": "steering-message"]
			part["id"] = chunk["id"]
			part["parts"] = chunk["parts"]
			message.parts.append(part)
		case "tool-input-start":
			guard let toolCallId = chunk["toolCallId"]?.string, let toolName = chunk["toolName"]?.string else { return }
			let dynamic = chunk["dynamic"]?.bool ?? false
			partialToolCalls[toolCallId] = PartialToolCall(
				text: "", toolName: toolName, dynamic: dynamic, inputEncoding: chunk["inputEncoding"],
				title: chunk["title"], toolMetadata: chunk["toolMetadata"]
			)
			updateTool(dynamic: dynamic, toolCallId: toolCallId, toolName: toolName, state: "input-streaming", fields: [
				"inputEncoding": chunk["inputEncoding"], "providerExecuted": chunk["providerExecuted"],
				"providerMetadata": chunk["providerMetadata"],
			], title: chunk["title"], toolMetadata: chunk["toolMetadata"])
		case "tool-input-delta":
			guard let toolCallId = chunk["toolCallId"]?.string, var partial = partialToolCalls[toolCallId] else { return }
			partial.text += chunk["inputTextDelta"]?.string ?? ""
			partialToolCalls[toolCallId] = partial
			let input: JSONValue? = partial.inputEncoding?.string == "text" ? .string(partial.text) : PartialJSON.parse(partial.text)
			updateTool(dynamic: partial.dynamic, toolCallId: toolCallId, toolName: partial.toolName, state: "input-streaming", fields: [
				"inputEncoding": partial.inputEncoding, "input": input, "rawInput": .string(partial.text),
			], title: partial.title, toolMetadata: partial.toolMetadata)
		case "tool-input-available", "tool-input-error":
			guard let toolCallId = chunk["toolCallId"]?.string, let toolName = chunk["toolName"]?.string else { return }
			let available = type == "tool-input-available"
			let dynamic: Bool
			if available {
				dynamic = chunk["dynamic"]?.bool ?? false
			} else if let existing = currentStepToolIndex(toolCallId) {
				dynamic = message.parts[existing]["type"]?.string == "dynamic-tool"
			} else {
				dynamic = chunk["dynamic"]?.bool ?? false
			}
			updateTool(dynamic: dynamic, toolCallId: toolCallId, toolName: toolName, state: available ? "input-available" : "output-error", fields: [
				"input": chunk["input"], "errorText": chunk["errorText"], "providerExecuted": chunk["providerExecuted"],
				"providerMetadata": chunk["providerMetadata"],
			], title: available ? chunk["title"] : nil, toolMetadata: chunk["toolMetadata"])
		case "tool-approval-request":
			guard let index = toolIndex(chunk["toolCallId"]?.string) else { return }
			var approval: JSONValue = ["id": chunk["approvalId"] ?? .null]
			approval["descriptor"] = chunk["approvalDescriptor"]
			approval["inputSchemaInput"] = chunk["inputSchemaInput"]
			approval["requestReason"] = chunk["reason"]
			if chunk["isAutomatic"]?.bool == true { approval["isAutomatic"] = true }
			approval["signature"] = chunk["signature"]
			message.parts[index]["state"] = "approval-requested"
			message.parts[index]["approval"] = approval
		case "tool-approval-response":
			guard let approvalId = chunk["approvalId"],
				let index = message.parts.lastIndex(where: { Self.isTool($0) && $0["approval"]?["id"] == approvalId })
			else { return }
			var approval = message.parts[index]["approval"] ?? ["id": approvalId]
			approval["approved"] = chunk["approved"]
			if let reason = chunk["reason"] { approval["reason"] = reason }
			message.parts[index]["state"] = "approval-responded"
			message.parts[index]["approval"] = approval
			if let executed = chunk["providerExecuted"] { message.parts[index]["providerExecuted"] = executed }
			if let metadata = chunk["providerMetadata"] { message.parts[index]["callProviderMetadata"] = metadata }
		case "tool-output-denied":
			guard let index = toolIndex(chunk["toolCallId"]?.string) else { return }
			message.parts[index]["state"] = "output-denied"
		case "tool-output-available", "tool-output-error":
			guard let toolCallId = chunk["toolCallId"]?.string, let index = toolIndex(toolCallId) else { return }
			let part = message.parts[index]
			let dynamic = part["type"]?.string == "dynamic-tool"
			let toolName = dynamic ? part["toolName"]?.string ?? "" : String((part["type"]?.string ?? "").dropFirst(5))
			let available = type == "tool-output-available"
			var fields: [String: JSONValue?] = [
				"input": part["input"], "providerExecuted": chunk["providerExecuted"], "providerMetadata": chunk["providerMetadata"],
			]
			if available {
				fields["output"] = chunk["output"]
				fields["preliminary"] = chunk["preliminary"]
			} else {
				fields["errorText"] = chunk["errorText"]
				if !dynamic { fields["rawInput"] = part["rawInput"] }
			}
			updateTool(dynamic: dynamic, toolCallId: toolCallId, toolName: toolName, state: available ? "output-available" : "output-error",
				fields: fields, title: part["title"], toolMetadata: chunk["toolMetadata"] ?? part["toolMetadata"], at: index)
		default:
			guard type.hasPrefix("data-") else { return }
			if chunk["transient"]?.bool == true { return }
			if let dataID = chunk["id"],
				let index = message.parts.firstIndex(where: { $0["type"]?.string == type && $0["id"] == dataID })
			{
				message.parts[index]["data"] = chunk["data"]
			} else {
				message.parts.append(chunk)
			}
		}
	}

	// MARK: - Tool parts

	private static func isTool(_ part: JSONValue) -> Bool {
		let type = part["type"]?.string ?? ""
		return type.hasPrefix("tool-") || type == "dynamic-tool"
	}

	/// Indices of the parts after the last `step-start`.
	private var currentStepRange: Range<Int> {
		let start = (message.parts.lastIndex { $0["type"]?.string == "step-start" } ?? -1) + 1
		return start..<message.parts.count
	}

	private func currentStepToolIndex(_ toolCallId: String) -> Int? {
		currentStepRange.first { Self.isTool(message.parts[$0]) && message.parts[$0]["toolCallId"]?.string == toolCallId }
	}

	/// The tool part for a call: in the current step, else the latest anywhere.
	private func toolIndex(_ toolCallId: String?) -> Int? {
		guard let toolCallId else { return nil }
		return currentStepToolIndex(toolCallId)
			?? message.parts.lastIndex { Self.isTool($0) && $0["toolCallId"]?.string == toolCallId }
	}

	/// `updateToolPart`/`updateDynamicToolPart`: updates the call's part in the current step, or adds one.
	/// `fields` holds what the options carry; a missing or nil field is left undefined, as in JavaScript.
	private mutating func updateTool(
		dynamic: Bool, toolCallId: String, toolName: String, state: String, fields: [String: JSONValue?],
		title: JSONValue?, toolMetadata: JSONValue?, at existing: Int? = nil
	) {
		let field = { (key: String) -> JSONValue? in fields[key] ?? nil }
		let providerMetadata = field("providerMetadata")
		let isResult = state == "output-available" || state == "output-error"
		let index = existing ?? currentStepRange.first {
			let part = message.parts[$0]
			let type = part["type"]?.string ?? ""
			return (dynamic ? type == "dynamic-tool" : type.hasPrefix("tool-")) && part["toolCallId"]?.string == toolCallId
		}
		if let index {
			var part = message.parts[index]
			part["state"] = .string(state)
			if dynamic { part["toolName"] = .string(toolName) } else { part["type"] = .string("tool-\(toolName)") }
			for key in ["input", "output", "errorText", "rawInput", "preliminary"] { part[key] = field(key) }
			part["inputEncoding"] = field("inputEncoding")
			if let title { part["title"] = title }
			if let toolMetadata { part["toolMetadata"] = toolMetadata }
			part["providerExecuted"] = field("providerExecuted") ?? part["providerExecuted"]
			if let providerMetadata { part[isResult ? "resultProviderMetadata" : "callProviderMetadata"] = providerMetadata }
			message.parts[index] = part
		} else {
			var part: JSONValue = ["type": .string(dynamic ? "dynamic-tool" : "tool-\(toolName)"), "toolCallId": .string(toolCallId), "state": .string(state)]
			if dynamic { part["toolName"] = .string(toolName) }
			part["title"] = title
			part["toolMetadata"] = toolMetadata
			for key in ["input", "inputEncoding", "output", "rawInput", "errorText", "providerExecuted", "preliminary"] { part[key] = field(key) }
			if let providerMetadata { part[isResult ? "resultProviderMetadata" : "callProviderMetadata"] = providerMetadata }
			message.parts.append(part)
		}
	}

	private mutating func mergeMetadata(_ metadata: JSONValue?) {
		guard let metadata, metadata != .null else { return }
		message.metadata = message.metadata.map { $0.merging(metadata) } ?? metadata
	}
}

/// Best-effort parse of a JSON prefix (a tool's input while it streams): closes open strings, arrays and
/// objects. Nil when even that doesn't parse.
enum PartialJSON {
	static func parse(_ text: String) -> JSONValue? {
		if let value = JSONValue.parse(text) { return value }
		var closers: [Character] = []
		var inString = false
		var escaped = false
		for char in text {
			if inString {
				if escaped { escaped = false } else if char == "\\" { escaped = true } else if char == "\"" { inString = false }
				continue
			}
			switch char {
			case "\"": inString = true
			case "{": closers.append("}")
			case "[": closers.append("]")
			case "}", "]": if !closers.isEmpty { closers.removeLast() }
			default: break
			}
		}
		var repaired = text
		if inString { repaired += escaped ? "\\\"" : "\"" }
		while let last = repaired.last, last == "," || last == ":" || last.isWhitespace { repaired.removeLast() }
		repaired += String(closers.reversed())
		return JSONValue.parse(repaired)
	}
}
