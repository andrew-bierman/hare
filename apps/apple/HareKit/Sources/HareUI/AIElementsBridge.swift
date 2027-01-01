import AIElementsSwift
import HareKit
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Maps `HareUI` design tokens onto `AIElementsSwift`'s theme environment.
public enum HareAIElementsTheme {
	public static var standard: AIElementsTheme {
		AIElementsTheme(
			surface: HareColors.secondaryBackground,
			border: HareColors.secondaryLabel.opacity(0.16),
			accent: HareColors.accent,
			muted: HareColors.secondaryLabel,
			glassCornerRadius: HareRadius.lg
		)
	}

	/// Dynamic system-color syntax palette for `AICodeBlock` across light, dark, and high-contrast appearances.
	public static var codePalette: AICodePalette {
		AICodePalette(
			keyword: .purple,
			string: HareColors.success,
			comment: HareColors.secondaryLabel,
			number: HareColors.warning,
			plain: HareColors.label
		)
	}
}

/// Maps a Markdown fenced code block info string (e.g. `"tsx"`, `"swift title=App.swift"`) onto `AICodeLanguage`.
public func hareCodeLanguage(for fenceTag: String?) -> AICodeLanguage {
	guard let raw = fenceTag?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
		return .plainText
	}
	let token = raw.split(whereSeparator: \.isWhitespace).first.map(String.init)?.lowercased() ?? ""
	switch token {
	case "swift":
		return .swift
	case "ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs":
		return .typescript
	case "py", "python", "python3":
		return .python
	case "json", "jsonc", "jsonl", "ndjson":
		return .json
	case "sh", "bash", "zsh", "shell", "console":
		return .bash
	case "go", "golang":
		return .go
	default:
		return .plainText
	}
}

/// Returns an explicit header title when a Markdown fence tag names a format not directly represented
/// by `AICodeLanguage` (e.g. `"sql"`, `"yaml"`, `"rust"`), keeping known languages concise.
public func hareCodeBlockTitle(for fenceTag: String?, resolvedLanguage: AICodeLanguage) -> String? {
	guard resolvedLanguage == .plainText,
		let raw = fenceTag?.trimmingCharacters(in: .whitespacesAndNewlines),
		!raw.isEmpty
	else {
		return nil
	}
	let token = raw.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
	let lower = token.lowercased()
	if token.isEmpty || lower == "text" || lower == "plaintext" || lower == "txt" {
		return nil
	}
	return token
}

/// Bridges a Markdown fenced code block onto `AIElementsSwift.AICodeBlock` with Hare theme tokens,
/// syntax highlighting, line-wrap/line-number controls, and `Equatable` diffing.
public struct HareAICodeBlock: View, Equatable {
	private let code: String
	private let languageTag: String?
	private let showsLineNumbers: Bool?

	public init(
		code: String,
		languageTag: String? = nil,
		showsLineNumbers: Bool? = nil
	) {
		self.code = code
		self.languageTag = languageTag
		self.showsLineNumbers = showsLineNumbers
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.code == rhs.code
			&& lhs.languageTag == rhs.languageTag
			&& lhs.showsLineNumbers == rhs.showsLineNumbers
	}

	public var body: some View {
		let language = hareCodeLanguage(for: languageTag)
		let title = hareCodeBlockTitle(for: languageTag, resolvedLanguage: language)
		let lineNumbers = showsLineNumbers ?? (AICodeTokenizer.lineCount(for: code) >= 3)
		AICodeBlock(
			code,
			language: language,
			title: title,
			showsLineNumbers: lineNumbers,
			palette: HareAIElementsTheme.codePalette
		)
		.hareAIElementsTheme()
	}
}

public extension View {
	/// Applies Hare's `AIElementsTheme` tokens to descendant `AIElementsSwift` components.
	func hareAIElementsTheme() -> some View {
		environment(\.aiElementsTheme, HareAIElementsTheme.standard)
	}
}

public extension View {
	/// Gives every disclosure in a conversation the same quiet arrow and uncoloured title.
	func hareDisclosureStyle() -> some View {
		disclosureGroupStyle(.aiElements)
	}
}

/// What a tool will do: labelled rows for simple arguments, with the exact JSON one tap away.
public struct HareAIToolInput: View {
	private let text: String

	public init(text: String) {
		self.text = text
	}

	public var body: some View {
		AIToolInput(text).hareAIElementsTheme()
	}
}

/// Maps `HareKit.UIPart.ToolPart.effectiveState` strings onto `AIElementsSwift.AIToolState`.
public func hareToolState(for effectiveState: String) -> AIToolState {
	switch effectiveState {
	case "input-streaming", "input-available", "approval-responded":
		.running
	case "approval-requested":
		.pending
	case "output-available":
		.completed
	case "output-error":
		.failed
	case "output-denied":
		.cancelled
	default:
		.pending
	}
}

/// Maps `HareKit` reasoning streaming state onto `AIElementsSwift.AIReasoningState`.
public func hareReasoningState(isStreaming: Bool, hasText: Bool) -> AIReasoningState {
	if isStreaming {
		return hasText ? .streaming : .waiting
	}
	return .completed
}

/// Bridges a `HareKit.UIPart.ToolPart` onto `AIElementsSwift.AITool` with Hare theme tokens.
public struct HareAIToolCard: View {
	private let part: UIPart.ToolPart
	private let inputText: String?
	private let outputText: String?
	private let initiallyExpanded: Bool

	public init(
		part: UIPart.ToolPart,
		inputText: String? = nil,
		outputText: String? = nil,
		initiallyExpanded: Bool = false
	) {
		self.part = part
		self.inputText = inputText
		self.outputText = outputText
		self.initiallyExpanded = initiallyExpanded
	}

	public var body: some View {
		AITool(
			title: UIPart.toolTitle(part.name),
			state: hareToolState(for: part.effectiveState),
			input: inputText,
			output: outputText,
			error: part.errorText,
			initiallyExpanded: initiallyExpanded
		)
		.hareAIElementsTheme()
	}
}

/// Bridges `HareKit` reasoning summary text onto `AIElementsSwift.AIReasoning` with Hare theme tokens.
public struct HareAIReasoningDisclosure: View {
	private let summary: String
	private let isStreaming: Bool
	private let elapsedSeconds: TimeInterval?
	private let initiallyExpanded: Bool

	public init(
		summary: String,
		isStreaming: Bool,
		elapsedSeconds: TimeInterval? = nil,
		initiallyExpanded: Bool = false
	) {
		self.summary = summary
		self.isStreaming = isStreaming
		self.elapsedSeconds = elapsedSeconds
		self.initiallyExpanded = initiallyExpanded
	}

	public var body: some View {
		AIReasoning(
			summary: summary,
			state: hareReasoningState(isStreaming: isStreaming, hasText: !summary.isEmpty),
			elapsedSeconds: elapsedSeconds,
			initiallyExpanded: initiallyExpanded
		)
		.hareAIElementsTheme()
	}
}

/// A starter prompt suggestion pairing a concise chip label with the full prompt text sent to the agent.
public struct HarePromptSuggestion: Identifiable, Equatable, Sendable {
	public let id: String
	public let title: String
	public let prompt: String
	public let icon: AIIconName?

	public init(
		id: String? = nil,
		title: String,
		prompt: String,
		icon: AIIconName? = nil
	) {
		self.id = id ?? title
		self.title = title
		self.prompt = prompt
		self.icon = icon
	}
}

/// Default empty-thread starter prompts tailored to an agent name.
public func hareDefaultPromptSuggestions(agentName: String) -> [HarePromptSuggestion] {
	let trimmed = agentName.trimmingCharacters(in: .whitespacesAndNewlines)
	let name = trimmed.isEmpty ? "this agent" : trimmed
	return [
		HarePromptSuggestion(
			id: "capabilities",
			title: "What can you do?",
			prompt: "What can you help me with, \(name)?",
			icon: .brain
		),
		HarePromptSuggestion(
			id: "summarize",
			title: "Summarize priorities",
			prompt: "Help me organize and prioritize my tasks for today.",
			icon: .fileText
		),
		HarePromptSuggestion(
			id: "draft",
			title: "Draft a message",
			prompt: "Help me draft a clear, concise update.",
			icon: .squarePen
		),
	]
}

/// Bridges `HarePromptSuggestion` items onto `AIElementsSwift.AISuggestions` with
///  `HareAIElementsTheme.standard`.
public struct HareAISuggestionsBar: View, Equatable {
	private let suggestions: [HarePromptSuggestion]
	private let layout: AISuggestionsLayout
	private let onSelect: (HarePromptSuggestion) -> Void

	public init(
		suggestions: [HarePromptSuggestion],
		layout: AISuggestionsLayout = .wrapping,
		onSelect: @escaping (HarePromptSuggestion) -> Void
	) {
		self.suggestions = suggestions
		self.layout = layout
		self.onSelect = onSelect
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.suggestions == rhs.suggestions && lhs.layout == rhs.layout
	}

	public var body: some View {
		let items = suggestions.map { AISuggestion(id: $0.id, title: $0.title, icon: $0.icon) }
		let byID = Dictionary(suggestions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
		AISuggestions(suggestions: items, layout: layout) { chosen in
			if let suggestion = byID[chosen.id] {
				onSelect(suggestion)
			}
		}
		.hareAIElementsTheme()
	}
}

/// Maps a workflow step type string onto `AIElementsSwift.AIWorkflowNodeKind`.
public func hareWorkflowNodeKind(for stepType: String) -> AIWorkflowNodeKind {
	switch stepType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
	case "agent": .agent
	case "approval": .condition
	case "sleep": .trigger
	case "tool": .tool
	case "output": .output
	default: .agent
	}
}

/// Maps a typed `HareKit.WorkflowStepType` onto `AIElementsSwift.AIWorkflowNodeKind`.
public func hareWorkflowNodeKind(for stepType: WorkflowStepType) -> AIWorkflowNodeKind {
	hareWorkflowNodeKind(for: stepType.rawValue)
}

/// Maps a live `HareKit.WorkflowStepStatus` onto `AIElementsSwift.AIPlanStepStatus`.
public func hareWorkflowPlanStatus(for status: WorkflowStepStatus) -> AIPlanStepStatus {
	switch status {
	case .pending: .pending
	case .running, .waiting: .running
	case .completed: .completed
	case .failed, .cancelled: .failed
	case .skipped: .skipped
	}
}

/// Pure node-and-edge graph model bridged onto `AIElementsSwift.AIWorkflowCanvas`.
public struct HareWorkflowGraph: Equatable, Sendable {
	public let nodes: [AIWorkflowNode]
	public let edges: [AIWorkflowEdge]

	public init(nodes: [AIWorkflowNode], edges: [AIWorkflowEdge]) {
		self.nodes = nodes
		self.edges = edges
	}

	/// Builds a preview DAG graph from a saved workflow definition's step summaries.
	public static func from(steps: [AgentWorkflowStepSummary]) -> HareWorkflowGraph {
		let nodeIDs = Set(steps.map(\.id))
		let nodes = steps.map { step in
			AIWorkflowNode(
				id: step.id,
				title: step.id,
				subtitle: step.prompt ?? step.type,
				kind: hareWorkflowNodeKind(for: step.type),
				status: .pending
			)
		}
		var edges: [AIWorkflowEdge] = []
		edges.reserveCapacity(steps.count)
		for (index, step) in steps.enumerated() {
			if let next = step.next, nodeIDs.contains(next) {
				edges.append(AIWorkflowEdge(sourceID: step.id, targetID: next))
			} else if step.next == nil, index + 1 < steps.count {
				edges.append(AIWorkflowEdge(sourceID: step.id, targetID: steps[index + 1].id))
			}
		}
		return HareWorkflowGraph(nodes: nodes, edges: edges)
	}

	/// Builds a live status-colored DAG graph from an active or completed workflow run's steps.
	public static func from(stepRuns: [WorkflowStepRun], definition: AgentWorkflowOption? = nil) -> HareWorkflowGraph {
		let definedByID = Dictionary(
			(definition?.steps ?? []).map { ($0.id, $0) },
			uniquingKeysWith: { first, _ in first }
		)
		let nodeIDs = Set(stepRuns.map(\.id))
		let nodes = stepRuns.map { step in
			AIWorkflowNode(
				id: step.id,
				title: step.id,
				subtitle: step.statusLabel,
				kind: hareWorkflowNodeKind(for: step.type),
				status: hareWorkflowPlanStatus(for: step.status)
			)
		}
		var edges: [AIWorkflowEdge] = []
		edges.reserveCapacity(stepRuns.count)
		for (index, step) in stepRuns.enumerated() {
			if let next = definedByID[step.id]?.next, nodeIDs.contains(next) {
				edges.append(AIWorkflowEdge(sourceID: step.id, targetID: next))
			} else if definedByID[step.id]?.next == nil, index + 1 < stepRuns.count {
				edges.append(AIWorkflowEdge(sourceID: step.id, targetID: stepRuns[index + 1].id))
			}
		}
		return HareWorkflowGraph(nodes: nodes, edges: edges)
	}
}

/// Interactive pan/zoom DAG canvas bridging `HareWorkflowGraph` onto `AIElementsSwift.AIWorkflowCanvas`.
public struct HareAIWorkflowCanvas: View, Equatable {
	private let graph: HareWorkflowGraph
	private let selectedNodeID: String?
	private let onSelectNode: ((String) -> Void)?

	public init(
		graph: HareWorkflowGraph,
		selectedNodeID: String? = nil,
		onSelectNode: ((String) -> Void)? = nil
	) {
		self.graph = graph
		self.selectedNodeID = selectedNodeID
		self.onSelectNode = onSelectNode
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.graph == rhs.graph && lhs.selectedNodeID == rhs.selectedNodeID
	}

	public var body: some View {
		AIWorkflowCanvas(
			nodes: graph.nodes,
			edges: graph.edges,
			selectedNodeID: selectedNodeID,
			onSelectNode: onSelectNode.map { handler in { node in handler(node.id) } }
		)
		.hareAIElementsTheme()
	}
}

/// Maps `HareKit.SubAgentRun.Status` onto `AIElementsSwift.AIAgentStatus`.
public func hareAgentStatus(for status: SubAgentRun.Status, hasProgress: Bool = false) -> AIAgentStatus {
	switch status {
	case .running: hasProgress ? .working : .thinking
	case .completed: .completed
	case .error: .failed
	case .aborted, .interrupted: .cancelled
	}
}

/// Computes lightweight execution metrics for a `HareKit.SubAgentRun`.
public func hareAgentMetrics(for run: SubAgentRun) -> AIAgentMetrics? {
	let toolCount = run.message.uiParts.reduce(0) { count, part in
		if case .tool = part { return count + 1 }
		return count
	}
	guard toolCount > 0 else { return nil }
	return AIAgentMetrics(toolCallCount: toolCount)
}

/// Bridges a `HareKit.SubAgentRun` onto `AIElementsSwift.AIAgentCard` with Hare theme tokens.
public struct HareAISubAgentCard: View, Equatable {
	private let run: SubAgentRun
	private let onInspect: (() -> Void)?

	public init(run: SubAgentRun, onInspect: (() -> Void)? = nil) {
		self.run = run
		self.onInspect = onInspect
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	public var body: some View {
		let progressText = run.progress?.text
		let taskSummary: String? = {
			if let error = run.error, !error.isEmpty { return error }
			if let summary = run.summary, !summary.isEmpty { return summary }
			if let progressText, !progressText.isEmpty { return progressText }
			let streamed = run.text.trimmingCharacters(in: .whitespacesAndNewlines)
			return streamed.isEmpty ? nil : streamed
		}()
		AIAgentCard(
			name: run.name,
			role: "Sub-agent",
			status: hareAgentStatus(for: run.status, hasProgress: progressText != nil),
			currentTask: taskSummary,
			metrics: hareAgentMetrics(for: run),
			onInspect: onInspect
		)
		.hareAIElementsTheme()
	}
}
#endif
