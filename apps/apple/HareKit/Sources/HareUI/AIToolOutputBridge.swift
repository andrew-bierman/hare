#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import HareKit
import SwiftUI

/// Structured representation of a Hare `execute` code-execution tool call for `HareAISandboxOutputCard`.
public struct HareSandboxSnapshot: Equatable, Sendable {
	public enum Status: String, Equatable, Sendable {
		case idle
		case running
		case succeeded
		case failed
		case cancelled
	}

	public let title: String
	public let runtime: String
	public let status: Status
	public let code: String?
	public let stdout: String?
	public let stderr: String?

	public init(
		title: String = "Code Execution",
		runtime: String = "JS Sandbox",
		status: Status,
		code: String? = nil,
		stdout: String? = nil,
		stderr: String? = nil
	) {
		self.title = title
		self.runtime = runtime
		self.status = status
		self.code = code
		self.stdout = stdout
		self.stderr = stderr
	}
}

/// Structured representation of a shell/command tool call with terminal output for `HareAITerminalOutputCard`.
public struct HareTerminalSnapshot: Equatable, Sendable {
	public let command: String?
	public let output: String
	public let exitCode: Int?
	public let isRunning: Bool

	public init(
		command: String? = nil,
		output: String,
		exitCode: Int? = nil,
		isRunning: Bool = false
	) {
		self.command = command
		self.output = output
		self.exitCode = exitCode
		self.isRunning = isRunning
	}
}

private let hareTerminalToolNames: Set<String> = [
	"bash",
	"shell",
	"sh",
	"zsh",
	"terminal",
	"exec",
	"run_command",
	"run_shell",
	"command",
]

private func nonEmptyText(_ value: String?) -> String? {
	guard let value else { return nil }
	return value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : value
}

private func firstNonEmptyLine(_ value: String?) -> String? {
	guard let value else { return nil }
	for line in value.split(whereSeparator: \.isNewline) {
		let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
		if !trimmed.isEmpty { return trimmed }
	}
	return nil
}

private func formattedJSONResult(_ value: JSONValue?) -> String? {
	guard let value else { return nil }
	switch value {
	case .null:
		return nil
	case .string(let text):
		return nonEmptyText(text)
	default:
		return nonEmptyText(value.prettyString)
	}
}

private func extractLogs(from output: JSONValue?) -> String? {
	guard let logs = output?["logs"] else { return nil }
	if let text = logs.string {
		return nonEmptyText(text)
	}
	if let items = logs.array {
		let joined = items.compactMap { item -> String? in
			if let s = item.string { return s }
			if case .null = item { return nil }
			return item.jsonString
		}.joined(separator: "\n")
		return nonEmptyText(joined)
	}
	return nil
}

/// Extracts a `HareSandboxSnapshot` from a Hare `execute` (`tools.codeExecution`) tool part.
/// Returns `nil` for non-sandbox tools or when there is no code/output to show yet.
public func hareSandboxSnapshot(for tool: UIPart.ToolPart) -> HareSandboxSnapshot? {
	guard tool.name == UIPart.ToolPart.codeExecutionToolName else { return nil }

	let code = nonEmptyText(tool.input?["code"]?.string ?? tool.input?.string)
	let logs = extractLogs(from: tool.output)
	let result = formattedJSONResult(tool.output?["result"])
	let directStdout = nonEmptyText(tool.output?["stdout"]?.string)

	let stdoutParts = [logs, result].compactMap { $0 }
	let stdout = stdoutParts.isEmpty ? directStdout : stdoutParts.joined(separator: "\n\n")
	let stderr = nonEmptyText(
		tool.output?["error"]?.string ?? tool.output?["stderr"]?.string ?? tool.errorText
	)

	let status: HareSandboxSnapshot.Status = switch tool.effectiveState {
	case "input-streaming", "input-available", "approval-responded":
		.running
	case "approval-requested":
		.idle
	case "output-available":
		.succeeded
	case "output-error":
		.failed
	case "output-denied":
		.cancelled
	default:
		.idle
	}

	guard code != nil || stdout != nil || stderr != nil || status == .running else {
		return nil
	}

	return HareSandboxSnapshot(
		title: "Code Execution",
		runtime: "JS Sandbox",
		status: status,
		code: code,
		stdout: stdout,
		stderr: stderr
	)
}

/// Extracts a `HareTerminalSnapshot` for command/shell tools or structured stdout/stderr/ANSI outputs.
/// Returns `nil` for `execute` sandbox calls and ordinary non-terminal tools.
public func hareTerminalSnapshot(for tool: UIPart.ToolPart) -> HareTerminalSnapshot? {
	guard tool.name != UIPart.ToolPart.codeExecutionToolName else { return nil }

	let isRunning = ["input-streaming", "input-available", "approval-responded"].contains(tool.effectiveState)
	let normalizedName = UIPart.toolTitle(tool.name)
		.lowercased()
		.replacingOccurrences(of: " ", with: "_")
	let isShellTool = hareTerminalToolNames.contains(normalizedName)

	let command = firstNonEmptyLine(
		tool.input?["command"]?.string
			?? tool.input?["cmd"]?.string
			?? tool.input?["script"]?.string
	) ?? UIPart.toolTitle(tool.name)

	if let obj = tool.output?.object {
		let hasTerminalKey = obj["stdout"] != nil
			|| obj["stderr"] != nil
			|| obj["exitCode"] != nil
			|| obj["exit_code"] != nil
		guard hasTerminalKey else { return nil }

		let parts = [nonEmptyText(obj["stdout"]?.string), nonEmptyText(obj["stderr"]?.string)].compactMap { $0 }
		let combined = parts.isEmpty
			? (nonEmptyText(obj["output"]?.string) ?? nonEmptyText(tool.errorText))
			: parts.joined(separator: "\n")
		guard let output = combined else { return nil }

		let rawExit = obj["exitCode"]?.number ?? obj["exit_code"]?.number
		let explicitExit = rawExit.flatMap { $0.isFinite ? Int($0.rounded()) : nil }
		let exitCode: Int? = if let explicitExit {
			explicitExit
		} else if isRunning {
			nil
		} else if tool.effectiveState == "output-error" {
			1
		} else if tool.effectiveState == "output-available" {
			0
		} else {
			nil
		}

		return HareTerminalSnapshot(
			command: command,
			output: output,
			exitCode: exitCode,
			isRunning: isRunning
		)
	}

	if let text = nonEmptyText(tool.output?.string) {
		let hasANSI = text.utf8.contains(0x1B)
		guard hasANSI || isShellTool else { return nil }
		let exitCode: Int? = if isRunning {
			nil
		} else if tool.effectiveState == "output-error" {
			1
		} else if tool.effectiveState == "output-available" {
			0
		} else {
			nil
		}
		return HareTerminalSnapshot(
			command: command,
			output: text,
			exitCode: exitCode,
			isRunning: isRunning
		)
	}

	return nil
}

#if !os(watchOS) && !os(tvOS)
/// Maps `HareSandboxSnapshot.Status` onto `AIElementsSwift.AISandboxStatus`.
public func hareAISandboxStatus(for status: HareSandboxSnapshot.Status) -> AISandboxStatus {
	switch status {
	case .idle: .idle
	case .running: .running
	case .succeeded: .succeeded
	case .failed: .failed
	case .cancelled: .cancelled
	}
}

/// Bridges a Hare `execute` code run onto `AIElementsSwift.AISandboxOutput` with Liquid Glass tabs,
/// syntax-highlighted JavaScript code, stdout/stderr panes, and `Equatable` diffing.
public struct HareAISandboxOutputCard: View, Equatable {
	private let snapshot: HareSandboxSnapshot

	public init(snapshot: HareSandboxSnapshot) {
		self.snapshot = snapshot
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.snapshot == rhs.snapshot
	}

	public var body: some View {
		AISandboxOutput(
			title: snapshot.title,
			runtime: snapshot.runtime,
			language: .typescript,
			status: hareAISandboxStatus(for: snapshot.status),
			code: snapshot.code,
			stdout: snapshot.stdout,
			stderr: snapshot.stderr
		)
		.hareAIElementsTheme()
	}
}

/// Bridges ANSI-aware shell and command tool output onto `AIElementsSwift.AITerminalOutput`
/// with exit-code badges, tail collapse, plain-text copy, and `Equatable` diffing.
public struct HareAITerminalOutputCard: View, Equatable {
	private let snapshot: HareTerminalSnapshot

	public init(snapshot: HareTerminalSnapshot) {
		self.snapshot = snapshot
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.snapshot == rhs.snapshot
	}

	public var body: some View {
		AITerminalOutput(
			snapshot.output,
			command: snapshot.command,
			exitCode: snapshot.exitCode,
			isRunning: snapshot.isRunning
		)
		.hareAIElementsTheme()
	}
}
#endif
