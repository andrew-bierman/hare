import Foundation
import Testing

@testable import HareKit

struct JSONValueStreamReducerTests {
	@Test func parsePreservesBooleansNumbersNullStringsAndNestedStructures() throws {
		#expect(JSONValue.parse("true") == .bool(true))
		#expect(JSONValue.parse("false") == .bool(false))
		#expect(JSONValue.parse("1") == .number(1))
		#expect(JSONValue.parse("0") == .number(0))
		#expect(JSONValue.parse("3.5") == .number(3.5))
		#expect(JSONValue.parse("null") == .null)
		#expect(JSONValue.parse(#""hello""#) == .string("hello"))
		#expect(JSONValue.parse("") == nil)
		#expect(JSONValue.parse("{invalid") == nil)

		let parsed = try #require(JSONValue.parse(#"{"ok":true,"zero":0,"one":1,"items":[false,null,"x"]}"#))
		#expect(parsed["ok"] == .bool(true))
		#expect(parsed["zero"] == .number(0))
		#expect(parsed["one"] == .number(1))
		#expect(parsed["items"] == .array([.bool(false), .null, .string("x")]))
		#expect(parsed.jsonString == #"{"items":[false,null,"x"],"ok":true,"one":1,"zero":0}"#)
	}

	@Test func wholeNumbersTooLargeForADoubleKeepEveryDigit() throws {
		for digits in ["9007199254740993", "-9007199254740993", "1152921504606846976", "1234567890123456768", "1234567890123456789",
			"18446744073709551615", "1234567890123456789012345"] {
			let text = "{\"id\":\(digits)}"
			let parsed = try #require(JSONValue.parse(text))
			#expect(parsed.jsonString == text)
			let decoded = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
			#expect(decoded == parsed)
			#expect(decoded.jsonString == text)
			#expect(parsed["id"]?.number == Double(digits))
		}
		// Numbers a `Double` holds exactly stay ordinary numbers.
		#expect(JSONValue.parse("9007199254740992") == .number(9_007_199_254_740_992))
		for text in ["1e23", "1.2345678901234568e25", "1e300"] {
			let expected = JSONValue.number(try #require(Double(text)))
			#expect(JSONValue.parse(text) == expected)
			#expect(try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) == expected)
		}
	}

	@Test func questionsKeepLargeWholeNumbers() throws {
		let frame: JSONValue = try #require(JSONValue.parse("""
			{"type":"hare_elicitations","pending":[{"id":"e1","server":"linear","expiresAt":1900000000000,"mode":"form",
			"message":"Pick an ID","fields":[
			{"key":"id","label":"ID","required":true,"type":"integer","maximum":9223372036854775807},
			{"key":"ref","label":"Ref","required":true,"type":"number","maximum":9223372036854775807,"default":9223372036854775807}]}]}
			"""))
		let prompt = try #require(ElicitationPrompt.parseFrame(frame)?.first, "A large limit must not hide the question")
		guard case .form(_, let fields) = prompt.mode else { Issue.record("expected a form"); return }
		let typed: [String: ElicitationDraftValue] = ["id": .text("9007199254740993"), "ref": .text("9007199254740993")]
		let answer = JSONValue.object(ElicitationDraft.content(fields: fields, draft: typed))
		#expect(answer.jsonString == #"{"id":9007199254740993,"ref":9007199254740993}"#)

		// Neither the default nor the message about the limit may crash on a number past `Int`.
		#expect(ElicitationDraft.initial(for: fields)["ref"] == .text("9.223372036854776e+18"))
		#expect(ElicitationDraft.validationError(fields: fields, draft: ["id": .text("1"), "ref": .text("10000000000000000000")]) != nil)
		let long = ElicitationDraft.content(fields: fields, draft: ["ref": .text("10000000000000000001")])
		#expect(JSONValue.object(long).jsonString == #"{"ref":10000000000000000001}"#)
	}

	@Test func appendStringAndSubscriptMutationPreserveValuesInPlace() {
		var part: JSONValue = ["type": "text", "text": ""]
		part.appendString("Hello", forKey: "text")
		part.appendString("", forKey: "text")
		part.appendString(", world!", forKey: "text")
		part.appendString("seeded", forKey: "extra")
		part["state"] = "done"

		#expect(part["text"] == .string("Hello, world!"))
		#expect(part["extra"] == .string("seeded"))
		#expect(part["state"] == .string("done"))
	}

	@Test func reducerHandlesContinuationStepResetAndPartialToolJSON() {
		var first = MessageStreamReducer(messageId: "m1")
		first.apply(["type": "start-step"])
		first.apply(["type": "tool-input-start", "toolCallId": "c1", "toolName": "web_search"])
		first.apply(["type": "tool-input-delta", "toolCallId": "c1", "inputTextDelta": #"{"query":"swift "#])
		#expect(first.message.parts.last?["input"] == ["query": "swift "])
		first.apply(["type": "tool-input-delta", "toolCallId": "c1", "inputTextDelta": #"concurrency"}"#])
		first.apply(["type": "tool-approval-request", "toolCallId": "c1", "approvalId": "a1"])

		var continued = MessageStreamReducer(continuing: first.message)
		continued.apply(["type": "tool-approval-response", "approvalId": "a1", "approved": true])
		continued.apply(["type": "tool-output-available", "toolCallId": "c1", "output": ["hits": 2]])
		continued.apply(["type": "start-step"])
		continued.apply(["type": "text-start", "id": "t1"])
		continued.apply(["type": "text-delta", "id": "t1", "delta": "Draft"])
		continued.apply(["type": "reset-step"])
		continued.apply(["type": "text-start", "id": "t2"])
		continued.apply(["type": "text-delta", "id": "t2", "delta": "Final "])
		continued.apply(["type": "text-delta", "id": "t2", "delta": "answer"])
		continued.apply(["type": "text-end", "id": "t2"])

		#expect(continued.message.text == "Final answer")
		let toolPart = continued.message.parts.first { $0["toolCallId"] == "c1" }
		#expect(toolPart?["state"] == "output-available")
		#expect(toolPart?["output"] == ["hits": 2])
	}
}
