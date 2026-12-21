import Foundation

/// Where each definition field sits in the settings form, and its words: the same tabs, sections, labels and
/// hints as hare-web's settings page (`agent-settings.tsx`), and nothing it doesn't show. How a field is edited
/// comes from the definition JSON Schema (`DefinitionSchema`); only the catalog pickers are named here.
public enum SettingsTab: String, CaseIterable, Identifiable, Sendable {
	case model, chat, tools, voice, mcp, memory

	public var id: Self { self }

	public var title: String {
		switch self {
		case .model: "Model"
		case .chat: "Chat"
		case .tools: "Tools"
		case .voice: "Voice"
		case .mcp: "MCP"
		case .memory: "Memory"
		}
	}

	/// The definition sections; Memory is the member's own memory, edited through the agent.
	public var sections: [SettingsSection] { SettingsLayout.sections[self] ?? [] }
}

public struct SettingsSection: Identifiable, Sendable {
	public let title: String
	public let footer: String?
	public let fields: [SettingsField]
	public var id: String { title }
}

public struct SettingsField: Identifiable, Sendable {
	/// What fills a picker other than the schema's own enum.
	public enum Source: Sendable, Equatable {
		case schema
		/// A model id picked from the live catalog with prices.
		case catalog(CatalogKind)
		/// A speaker of the chosen text-to-speech model.
		case speaker
		/// The chat model's reasoning efforts, showing the effort actually sent.
		case effort
	}

	public let path: [String]
	public let label: String
	public let hint: String?
	public let source: Source
	/// Shown value = stored value / scale (milliseconds shown as seconds).
	public let scale: Double
	/// A stepper's step, in shown units.
	public let step: Double
	public let multiline: Bool
	/// Labels for enum values; the raw value otherwise.
	public let options: [String: String]

	public var id: String { path.joined(separator: ".") }

	init(
		_ path: String, _ label: String, hint: String? = nil, source: Source = .schema, scale: Double = 1,
		step: Double = 1, multiline: Bool = false, options: [String: String] = [:]
	) {
		self.path = path.split(separator: ".").map(String.init)
		self.label = label
		self.hint = hint
		self.source = source
		self.scale = scale
		self.step = step
		self.multiline = multiline
		self.options = options
	}
}

enum SettingsLayout {
	static let sections: [SettingsTab: [SettingsSection]] = [
		.model: [
			SettingsSection(
				title: "Model",
				footer: "Workers AI models that call tools, priced from Cloudflare's live catalog. Changes apply from the next turn.",
				fields: [
					SettingsField("model.id", "Chat model", source: .catalog(.chat)),
					SettingsField("model.reasoningEffort", "Reasoning effort", source: .effort),
					SettingsField(
						"model.fallbackId", "Fallback model",
						hint: "Answers when the chat model fails or times out, and writes compaction summaries.",
						source: .catalog(.chat)),
					SettingsField(
						"model.requestTimeoutMs", "Request timeout (seconds)",
						hint: "After this the call is abandoned and the fallback model answers.", scale: 1000, step: 5),
					SettingsField(
						"model.sessionAffinity", "Session affinity",
						hint: "Route a thread's turns to the same replica so its prompt prefix stays cached."),
				]),
			SettingsSection(
				title: "Agent", footer: nil,
				fields: [
					SettingsField("name", "Name"),
					SettingsField("description", "Description", multiline: true),
					SettingsField(
						"limits.dailyCapUsd", "Daily spend cap (USD)",
						hint: "The most this agent may be charged in a day, in its time zone, as billed (markup included). A turn stops after the step that reaches it; 0 stops every turn.",
						step: 0.5),
					SettingsField("timezone", "Time zone", hint: "IANA name, e.g. America/New_York."),
				]),
		],
		.chat: [
			SettingsSection(
				title: "Instructions", footer: nil,
				fields: [
					SettingsField(
						"instructions", "Standing instructions",
						hint: "Followed in every turn. Changes apply from the next message.", multiline: true),
					SettingsField(
						"memory.enabled", "Memory", hint: "Keep durable facts about each member across conversations."),
					SettingsField("memory.maxTokens", "Memory size (tokens)", step: 100),
				]),
			SettingsSection(
				title: "Conversation", footer: nil,
				fields: [
					SettingsField(
						"loop.messageConcurrency", "Messages sent during a reply",
						options: [
							"queue": "Queue: answer each in turn",
							"latest": "Latest: answer only the newest",
							"merge": "Merge: answer them together",
							"debounce": "Debounce: wait for a pause, then answer",
						]),
					SettingsField("loop.maxSteps", "Steps per turn", hint: "Model calls and tool rounds, 1–25."),
					SettingsField(
						"loop.stallTimeoutMs", "Stall timeout (seconds)",
						hint: "A turn with no progress for this long is stopped.", scale: 1000, step: 5),
				]),
			SettingsSection(
				title: "Compaction",
				footer: "Long threads are summarized by the fallback model so they fit the context window.",
				fields: [
					SettingsField("session.compactAfterTokens", "Compact after (tokens)", step: 1000),
					SettingsField(
						"session.keepRecentTokens", "Keep recent (tokens)",
						hint: "Left verbatim after a compaction; fewer than the trigger.", step: 1000),
					SettingsField(
						"session.trigger", "Measure by",
						options: ["reported": "The model's reported input tokens", "estimate": "An estimate from the text"]),
					SettingsField(
						"session.overflowGuardTokens", "Overflow guard (tokens)",
						hint: "Compact before a turn whose input would pass this. 0 turns it off.", step: 1000),
				]),
		],
		.tools: [
			SettingsSection(
				title: "Tools", footer: "What the agent may use. Hidden tools can't be searched either.",
				fields: [
					SettingsField(
						"tools.toolSearch", "Tool search",
						hint: "Find and call tools by description instead of listing them all."),
					SettingsField("tools.webSearch", "Web search", hint: "Search the web. Each search is charged."),
					SettingsField("tools.webFetch", "Web fetch", hint: "Read a web page."),
					SettingsField("tools.reminders", "Reminders", hint: "Schedule a message for later."),
					SettingsField(
						"tools.historySearch", "History search",
						hint: "Search this thread, including compacted messages."),
					SettingsField("tools.workspace", "Workspace", hint: "Read and write files in a per-thread workspace."),
					SettingsField(
						"tools.maxResultChars", "Tool result cap (characters)",
						hint: "Longer results are cut before the model reads them.", step: 500),
				]),
		],
		.voice: [
			SettingsSection(
				title: "Voice",
				footer: "Speech models from Workers AI's catalog with their prices. Calls also need voice turned on for the organization.",
				fields: [
					SettingsField("voice.enabled", "Voice calls"),
					SettingsField("voice.tts.model", "Text to speech", source: .catalog(.tts)),
					SettingsField("voice.tts.speaker", "Speaker", source: .speaker),
					SettingsField("voice.stt.model", "Speech to text", source: .catalog(.stt)),
					SettingsField("voice.plainSpeech", "Plain speech", hint: "Strip markdown and emoji before speaking."),
					SettingsField(
						"voice.minTranscriptChars", "Shortest transcript (characters)",
						hint: "Shorter utterances are ignored as noise."),
					SettingsField("voice.turnInstructions", "Voice instructions", multiline: true),
				]),
		],
		.mcp: [
			SettingsSection(
				title: "MCP servers",
				footer: "Tools from remote MCP servers, found through tool search. Each member signs in for themselves where a server asks. Changes apply once saved.",
				fields: [SettingsField("mcp.servers", "Servers")]),
		],
	]
}
