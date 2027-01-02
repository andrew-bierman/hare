import Foundation

extension StubHareClient {
	public static let sampleOrgs = [
		Org(id: "org_personal", name: "Personal", slug: "personal", role: .owner),
		Org(id: "org_team", name: "Team", slug: "team", role: .member),
	]

	public static let sampleAgents: [Org.ID: [Agent]] = [
		"org_personal": [
			Agent(id: "agent_assistant", name: "Assistant", templateId: "assistant", modelId: "@cf/moonshotai/kimi-k2.6"),
			Agent(id: "agent_notes", name: "Notes", templateId: "assistant", modelId: "@cf/zai-org/glm-4.7-flash"),
		],
		"org_team": [
			Agent(id: "agent_support", name: "Support", templateId: "assistant", modelId: nil),
		],
	]

	public static let sampleCatalog: [CatalogKind: [CatalogModel]] = [
		.chat: [
			CatalogModel(
				id: "@cf/moonshotai/kimi-k2.6", label: "kimi-k2.6", price: ["input": 600_000, "output": 2_500_000],
				contextWindow: 256_000, efforts: ["low", "medium", "high"]),
			CatalogModel(
				id: "@cf/google/gemma-4-26b-a4b-it", label: "gemma-4-26b-a4b-it",
				price: ["input": 100_000, "output": 300_000], contextWindow: 128_000),
		],
		.tts: [
			CatalogModel(
				id: "@cf/deepgram/aura-1", label: "aura-1", price: ["per 1k characters": 15000],
				voices: ["asteria", "luna"]),
		],
		.stt: [CatalogModel(id: "@cf/deepgram/flux", label: "flux", price: ["per audio minute": 5200])],
	]

	public static let sampleMcpCatalogEntries: [McpCatalogEntry] = [
		McpCatalogEntry(
			id: "openmemory", name: "openmemory", title: "OpenMemory",
			description: "Persistent, graph-aware personal memory across conversations.",
			url: "https://openmemory.biermancollective.com/mcp", transport: "streamable-http",
			source: "curated", requiresAuth: true, category: "data"),
		McpCatalogEntry(
			id: "cirque", name: "cirque", title: "Cirque",
			description: "Ski resort snow conditions, lift status, and mountain forecasts.",
			url: "https://mcp.cirque.ski/mcp", transport: "streamable-http",
			source: "curated"),
	]

	public static let sampleAgentOptions = AgentOptions(
		templates: [
			AgentOptions.Template(
				id: "assistant", title: "Assistant",
				description: "A helpful general-purpose assistant.", category: "General",
				modelId: "@cf/moonshotai/kimi-k2.6"),
			AgentOptions.Template(
				id: "coder", title: "Coder",
				description: "Writes and reviews code with a concise style.", category: "Engineering",
				modelId: nil),
		],
		models: (StubHareClient.sampleCatalog[.chat] ?? []).map { model in
			AgentOptions.Model(
				id: model.id, label: model.label,
				price: .init(
					input: model.price["input"] ?? 0, output: model.price["output"] ?? 0,
					cachedInput: model.price["cachedInput"]),
				contextWindow: model.contextWindow)
		},
		byokModels: []
	)

	/// One MCP server in each state a member can act on, for the connected apps UI.
	public static let sampleMcpServers = [
		McpServerStatus(name: "github", url: "https://mcp.example.com/github", state: .ready),
		McpServerStatus(
			name: "linear", url: "https://mcp.example.com/linear", state: .authenticating,
			authUrl: "https://login.example.com/authorize"),
		McpServerStatus(
			name: "sentry", url: "https://mcp.example.com/sentry", state: .failed, error: "Connection timed out."),
		McpServerStatus(name: "legacy", url: "http://mcp.example.com/legacy", state: .rejected, error: "Use https."),
	]

	/// A short thread with a tool call, a list and code, for the transcript UI.
	public static let sampleThread = [
		UIMessage.user("What changed in the release, and is anything still failing?", id: "stub-1"),
		UIMessage(id: "stub-2", role: .assistant, parts: [
			["type": "reasoning", "text": "Look at the release notes first."],
			["type": "tool-web_search", "toolCallId": "call-1", "state": "output-available", "input": [:], "output": [:]],
			["type": "text", "text": """
				Three things changed in **0.4**:

				- Voice calls reconnect after a dropped network.
				- Reminders use the agent's own timezone.
				- Settings load from the server.

				One check still fails. Run it again with:

				```sh
				bun run test apps/agents
				```
				"""],
		]),
		UIMessage.user("Send the summary to the team.", id: "stub-3"),
		UIMessage(id: "stub-4", role: .assistant, parts: [
			["type": "text", "text": "I can post it once you approve."],
			["type": "tool-send_message", "toolCallId": "call-2", "state": "approval-requested",
				"input": ["channel": "#team", "text": "0.4 shipped three fixes. One agents test still fails."],
				"approval": ["id": "approval-1"]],
		]),
	]

	/// A finished background task result message, for `-HareShowTasks YES`.
	public static let sampleTaskResultMessage = UIMessage(
		id: "stub-task-1", role: .user,
		metadata: ["source": "task", "name": "Research helper", "status": "completed"],
		parts: [["type": "text", "text": """
			Background task "Research helper" finished:

			Found 3 matching release notes and summarized the breaking changes for iOS and macOS.
			"""]])

	/// A running sub-agent frame with progress, for `-HareShowTasks YES`.
	public static let sampleRunningSubAgentFrame: JSONValue = [
		"type": "agent-tool-event",
		"parentToolCallId": "call-1",
		"event": [
			"kind": "started",
			"runId": "stub-run-1",
			"agentType": "Docs lookup",
			"display": ["name": "Docs lookup"],
		],
	]

	/// A progress update for `sampleRunningSubAgentFrame`.
	public static let sampleRunningSubAgentProgressFrame: JSONValue = [
		"type": "agent-tool-event",
		"parentToolCallId": "call-1",
		"event": [
			"kind": "chunk",
			"runId": "stub-run-1",
			"body": .string(JSONValue.object([
				"type": "data-agent-progress",
				"data": ["phase": "Reading", "message": "Release notes (2 of 5)", "fraction": 0.4],
			]).jsonString),
		],
	]

	/// A tall multi-screen thread with markdown, lists, code and tool cards for bottom-anchor scroll tests.
	public static let longSampleThread: [UIMessage] = {
		var result: [UIMessage] = [
			UIMessage.user("Opening message at the very top of the thread.", id: "stub-long-1"),
		]
		for index in 2...23 {
			if index.isMultiple(of: 2) {
				let reasoningText = JSONValue.string("Reviewing step \(index) across the workspace.")
				let callID = JSONValue.string("call-long-\(index)")
				let replyText = JSONValue.string("""
					Summary for turn **\(index)**:

					- Verified multi-paragraph markdown height during lazy scroll layout.
					- Checked that code blocks and tool pills expand beyond default row estimates.

					```sh
					swift test --filter ChatScrollStateTests
					```
					""")
				result.append(
					UIMessage(id: "stub-long-\(index)", role: .assistant, parts: [
						["type": "reasoning", "text": reasoningText],
						["type": "tool-web_search", "toolCallId": callID, "state": "output-available",
							"input": [:], "output": [:]],
						["type": "text", "text": replyText],
					])
				)
			} else {
				result.append(
					UIMessage.user(
						"Follow-up question #\(index): confirm the scroll position stays anchored to the newest reply.",
						id: "stub-long-\(index)"
					)
				)
			}
		}
		result.append(
			UIMessage(id: "stub-long-24", role: .assistant, parts: [
				["type": "text", "text": "Final message at the very bottom of the thread."],
			])
		)
		return result
	}()

	/// Content that breaks careless layouts: long words, wide code, a wide table and long tool output.
	/// For `-HareStubWideThread YES`, used by the overflow tests.
	public static let wideSampleThread: [UIMessage] = [
		UIMessage.user(
			"Why does NSPersistentCloudKitContainerSchemaInitializationOptionsConfiguration fail on "
				+ "https://example.com/releases/2027/01/a-very-long-path-without-any-natural-place-to-break-it?",
			id: "wide-1"),
		UIMessage(id: "wide-2", role: .assistant, parts: [
			["type": "reasoning", "text": """
				Compare the schema with the last release first, then check whether the container identifier changed \
				between the development and the production environment.
				"""],
			["type": "tool-tool_a1b2c3_search_release_notes_and_migration_guides", "toolCallId": "wide-call-1",
				"state": "output-available",
				"input": ["query": "NSPersistentCloudKitContainer schema initialization options configuration failure"],
				"output": ["stdout": .string(
					(1...40).map { "[\($0)/40] CompileSwift normal arm64 /Sources/Features/Synchronization/File\($0).swift" }
						.joined(separator: "\n"))]],
			["type": "tool-web_search", "toolCallId": "wide-call-2", "state": "output-error", "input": [:],
				"errorText": "The request to search.example.com timed out after 30 seconds, and the two retries failed."],
			["type": "text", "text": """
				## The container identifier changed between environments

				| Environment | Container identifier | Status | Last checked |
				| --- | --- | --- | --- |
				| Development | iCloud.com.example.development | Works | Today at 09:41 |
				| Production | iCloud.com.example.production.release | Fails on first launch | Yesterday at 18:20 |

				```swift
				let options = NSPersistentCloudKitContainerOptions(containerIdentifier: "iCloud.com.example.production.release")
				container.persistentStoreDescriptions.first?.cloudKitContainerOptions = options
				```

				1. Set the identifier for **every** build configuration.
				2. Run `initializeCloudKitSchema(options:)` once, then remove it.
				"""],
			["type": "source-url", "sourceId": "wide-source-1", "url": "https://developer.example.com/documentation/coredata",
				"title": "Mirroring a Core Data store with CloudKit, including schema initialization"],
			["type": "source-url", "sourceId": "wide-source-2", "url": "https://forums.example.org/thread/123456",
				"title": "Schema initialization fails in production"],
		]),
		UIMessage.user("Send that to the team.", id: "wide-3"),
		UIMessage(id: "wide-4", role: .assistant, parts: [
			["type": "text", "text": "I can post it once you approve."],
			["type": "tool-tool_slack1_send_message", "toolCallId": "wide-call-3", "state": "approval-requested",
				"input": ["channel": "#platform-synchronization-and-storage",
					"text": "The container identifier changed between environments. Set it for every build configuration."],
				"approval": ["id": "wide-approval-1"]],
		]),
	]
}
