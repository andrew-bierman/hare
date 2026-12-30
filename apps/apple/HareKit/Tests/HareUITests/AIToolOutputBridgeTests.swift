#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import HareKit
import SwiftUI
import Testing
@testable import HareUI

@Suite("HareUI sandbox and terminal tool output bridge")
struct AIToolOutputBridgeTests {
	private func makeToolPart(
		name: String,
		toolCallId: String,
		state: String,
		input: JSONValue? = nil,
		output: JSONValue? = nil,
		errorText: String? = nil
	) throws -> UIPart.ToolPart {
		var dict: [String: JSONValue] = [
			"type": .string("tool-\(name)"),
			"toolCallId": .string(toolCallId),
			"state": .string(state),
		]
		if let input { dict["input"] = input }
		if let output { dict["output"] = output }
		if let errorText { dict["errorText"] = .string(errorText) }
		guard case .tool(let part) = UIPart(.object(dict)) else {
			struct UnexpectedPartError: Error {}
			throw UnexpectedPartError()
		}
		return part
	}

	@Test func extractsCompletedSandboxCodeExecution() throws {
		let part = try makeToolPart(
			name: UIPart.ToolPart.codeExecutionToolName,
			toolCallId: "tc-1",
			state: "output-available",
			input: .object(["code": .string("const total = 2 + 2\nconsole.log(total)\nreturn total")]),
			output: .object([
				"status": .string("completed"),
				"executionId": .string("exec-1"),
				"logs": .array([.string("4")]),
				"result": .object(["sum": .number(4)]),
			])
		)
		let snapshot = try #require(hareSandboxSnapshot(for: part))
		#expect(snapshot.title == "Code Execution")
		#expect(snapshot.runtime == "JS Sandbox")
		#expect(snapshot.status == .succeeded)
		#expect(snapshot.code?.contains("const total = 2 + 2") == true)
		#expect(snapshot.stdout?.contains("4") == true)
		#expect(snapshot.stdout?.contains("\"sum\"") == true)
		#expect(snapshot.stderr == nil)
	}

	@Test func mapsPausedErrorAndDeniedSandboxStatuses() throws {
		let paused = try makeToolPart(
			name: "execute",
			toolCallId: "tc-paused",
			state: "output-available",
			input: .object(["code": .string("await tools.linear.createIssue()")]),
			output: .object(["status": .string("paused"), "executionId": .string("exec-p")])
		)
		#expect(hareSandboxSnapshot(for: paused)?.status == .idle)

		let failed = try makeToolPart(
			name: "execute",
			toolCallId: "tc-err",
			state: "output-available",
			input: .object(["code": .string("throw new Error('boom')")]),
			output: .object([
				"status": .string("error"),
				"executionId": .string("exec-e"),
				"error": .string("ReferenceError: boom"),
			])
		)
		let failedSnap = try #require(hareSandboxSnapshot(for: failed))
		#expect(failedSnap.status == .failed)
		#expect(failedSnap.stderr == "ReferenceError: boom")

		let denied = try makeToolPart(
			name: "execute",
			toolCallId: "tc-denied",
			state: "output-available",
			input: .object(["code": .string("await tools.delete()")]),
			output: .object(["status": .string("rejected"), "executionId": .string("exec-r")])
		)
		#expect(hareSandboxSnapshot(for: denied)?.status == .cancelled)

		let otherTool = try makeToolPart(
			name: "web_search",
			toolCallId: "tc-other",
			state: "output-available",
			input: .object(["query": .string("swift")]),
			output: .object(["results": .array([])])
		)
		#expect(hareSandboxSnapshot(for: otherTool) == nil)
	}

	@Test func extractsStructuredTerminalAndANSIToolOutputs() throws {
		let structured = try makeToolPart(
			name: "tool_srv1_run_command",
			toolCallId: "tc-term-1",
			state: "output-available",
			input: .object(["command": .string("swift test\necho done")]),
			output: .object([
				"stdout": .string("\u{1B}[32m✔\u{1B}[0m 12 tests passed"),
				"stderr": .string("warning: unused var"),
				"exitCode": .number(0),
			])
		)
		let term = try #require(hareTerminalSnapshot(for: structured))
		#expect(term.command == "swift test")
		#expect(term.output.contains("12 tests passed"))
		#expect(term.output.contains("warning: unused var"))
		#expect(term.exitCode == 0)
		#expect(!term.isRunning)

		let ansiString = try makeToolPart(
			name: "custom_build_tool",
			toolCallId: "tc-term-2",
			state: "output-error",
			input: .object(["cmd": .string("make build")]),
			output: .string("\u{1B}[31merror:\u{1B}[0m failed")
		)
		let ansiTerm = try #require(hareTerminalSnapshot(for: ansiString))
		#expect(ansiTerm.command == "make build")
		#expect(ansiTerm.exitCode == 1)

		let plainSearch = try makeToolPart(
			name: "web_search",
			toolCallId: "tc-search",
			state: "output-available",
			input: .object(["query": .string("hare")]),
			output: .string("Plain search summary without ANSI")
		)
		#expect(hareTerminalSnapshot(for: plainSearch) == nil)
	}

	#if !os(watchOS) && !os(tvOS)
	@MainActor
	@Test func sandboxAndTerminalBridgeViewsAreEquatable() {
		#expect(hareAISandboxStatus(for: .idle) == .idle)
		#expect(hareAISandboxStatus(for: .running) == .running)
		#expect(hareAISandboxStatus(for: .succeeded) == .succeeded)
		#expect(hareAISandboxStatus(for: .failed) == .failed)
		#expect(hareAISandboxStatus(for: .cancelled) == .cancelled)

		let s1 = HareSandboxSnapshot(status: .succeeded, code: "return 1", stdout: "1")
		let s2 = HareSandboxSnapshot(status: .failed, code: "return 1", stderr: "boom")
		#expect(HareAISandboxOutputCard(snapshot: s1) == HareAISandboxOutputCard(snapshot: s1))
		#expect(HareAISandboxOutputCard(snapshot: s1) != HareAISandboxOutputCard(snapshot: s2))

		let t1 = HareTerminalSnapshot(command: "ls", output: "README.md", exitCode: 0, isRunning: false)
		let t2 = HareTerminalSnapshot(command: "ls", output: "README.md", exitCode: 1, isRunning: false)
		#expect(HareAITerminalOutputCard(snapshot: t1) == HareAITerminalOutputCard(snapshot: t1))
		#expect(HareAITerminalOutputCard(snapshot: t1) != HareAITerminalOutputCard(snapshot: t2))
	}
	#endif
}
