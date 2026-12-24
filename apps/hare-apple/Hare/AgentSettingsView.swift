import HareKit
import SwiftUI

/// An agent's settings, rendered from the json-render spec hare-web serves (J1) with stock SwiftUI controls,
/// so the layout changes server-side. Owners and admins save a new version; members see it read-only but can
/// still edit their own memory.
struct AgentSettingsView: View {
	let agent: Agent
	/// The open chat, for the member's memory callables.
	let session: ChatSession?
	/// Closes the inspector; a sheet dismisses itself.
	var close: (() -> Void)?
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var model: SpecSettingsModel?
	@State private var noOrg = false
	@State private var showsMemory = false

	var body: some View {
		NavigationStack {
			Group {
				if let model, let render = model.renderModel {
					SettingsSpecForm(model: render)
						.disabled(model.isSaving)
				} else if let error = model?.loadError ?? (noOrg ? "No organization is selected." : nil) {
					ContentUnavailableView {
						Label("Couldn't Load Settings", systemImage: "exclamationmark.triangle")
					} description: {
						Text(error)
					} actions: {
						Button("Try Again") { Task { await model?.load() } }
					}
				} else {
					ProgressView()
				}
			}
			.navigationTitle("\(agent.name) Settings")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done") { if let close { close() } else { dismiss() } }
				}
				ToolbarItem(placement: .primaryAction) {
					Menu("More", systemImage: "ellipsis.circle") {
						Button("Your Memory", systemImage: "brain") { showsMemory = true }
						if let model, model.canEdit {
							Button("Discard Changes", systemImage: "arrow.uturn.backward", role: .destructive) {
								model.discard()
							}
							.disabled(!model.isDirty || model.isSaving)
						}
					}
				}
				if let model, model.canEdit {
					ToolbarItem(placement: .confirmationAction) {
						Button("Save") { Task { await model.save() } }
							.disabled(!model.canSave)
							.keyboardShortcut("s")
					}
				}
			}
			.safeAreaInset(edge: .top, spacing: 0) {
				if let session, !session.mcpServers.isEmpty {
					McpSettingsSection(session: session)
				}
			}
			.safeAreaInset(edge: .bottom) {
				if let model, let error = model.saveError {
					Label(error, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
						.padding()
						.frame(maxWidth: .infinity)
						.background(.bar)
				}
			}
			.sheet(isPresented: $showsMemory) {
				MemorySheet(
					session: session,
					enabled: model?.draft["memory"]?["enabled"]?.bool ?? true
				)
			}
		}
		.task(id: agent.id) {
			let model = app.agentSettings(for: agent)
			self.model = model
			noOrg = model == nil
			await model?.load()
		}
	}
}

/// This member's MCP servers and connection to each, pinned above the settings form while a chat
/// session is open. Ready servers can be restarted, failed ones retried, and servers awaiting
/// sign-in opened in the browser; refused URLs stay read-only with the refusal reason.
private struct McpSettingsSection: View {
	let session: ChatSession
	@Environment(\.openURL) private var openURL
	@State private var busyServer: String?

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			Label("Connected Apps", systemImage: "powerplug")
				.font(.callout.weight(.semibold))
			ForEach(session.mcpServers, id: \.name) { status in
				HStack(alignment: .firstTextBaseline, spacing: 8) {
					VStack(alignment: .leading, spacing: 2) {
						Text(status.name)
							.font(.callout.weight(.medium))
						Text(mcpSettingsStateText(status))
							.font(.caption)
							.foregroundStyle(status.state == .rejected ? .red : .secondary)
					}
					Spacer(minLength: 8)
					control(for: status)
				}
				.padding(.horizontal, 10)
				.padding(.vertical, 8)
				.background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
				.overlay(
					RoundedRectangle(cornerRadius: 10, style: .continuous)
						.strokeBorder(.separator.opacity(0.35))
				)
			}
		}
		.padding(.horizontal)
		.padding(.vertical, 8)
		.frame(maxWidth: .infinity, alignment: .leading)
		.background(.bar)
	}

	@ViewBuilder
	private func control(for status: McpServerStatus) -> some View {
		switch status.state {
		case .ready, .connected:
			HStack(spacing: 6) {
				McpStatusBadge(text: "Connected", tint: .green)
				restartButton(for: status)
			}
		case .authenticating:
			Button("Connect", systemImage: "link") {
				openAuthURL(status.authUrl)
			}
			.buttonStyle(.borderedProminent)
			.controlSize(.small)
			.disabled(mcpSettingsHTTPSURL(status.authUrl) == nil)
		case .failed:
			Button("Retry", systemImage: "arrow.clockwise") {
				reconnect(status)
			}
			.buttonStyle(.bordered)
			.controlSize(.small)
			.disabled(busyServer == status.name)
		case .rejected:
			McpStatusBadge(text: "Refused", tint: .red)
		case .connecting, .discovering:
			HStack(spacing: 6) {
				McpStatusBadge(text: "Connecting", tint: .secondary)
				restartButton(for: status)
			}
		}
	}

	private func restartButton(for status: McpServerStatus) -> some View {
		Button("Restart", systemImage: "arrow.clockwise") {
			reconnect(status)
		}
		.buttonStyle(.bordered)
		.controlSize(.small)
		.disabled(busyServer == status.name)
	}

	private func openAuthURL(_ raw: String?) {
		guard let url = mcpSettingsHTTPSURL(raw) else { return }
		_ = openURL(url)
	}

	private func reconnect(_ status: McpServerStatus) {
		guard busyServer == nil else { return }
		busyServer = status.name
		Task {
			await session.connectMcpServer(name: status.name)
			busyServer = nil
		}
	}
}

private struct McpStatusBadge: View {
	let text: String
	let tint: Color

	var body: some View {
		Text(text)
			.font(.caption2.weight(.medium))
			.foregroundStyle(tint)
			.padding(.horizontal, 7)
			.padding(.vertical, 2)
			.background(tint.opacity(0.14), in: Capsule())
	}
}

/// Why a server is not usable yet, in the member's words; provider text stays plain text.
private func mcpSettingsStateText(_ status: McpServerStatus) -> String {
	switch status.state {
	case .authenticating:
		"Needs sign-in. Its tools stay hidden until you connect."
	case .failed:
		if let error = status.error, !error.isEmpty { "Failed: \(error)" } else { "Failed to connect." }
	case .rejected:
		if let error = status.error, !error.isEmpty { "Refused: \(error)" } else { "Hare refuses this server URL." }
	case .ready, .connected, .connecting, .discovering:
		status.error ?? status.url
	}
}

/// Only an https sign-in URL is ever opened.
private func mcpSettingsHTTPSURL(_ raw: String?) -> URL? {
	guard let raw, let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
		return nil
	}
	return url
}

/// The member's own memory with this agent, through the agent's `getMemory`/`setMemory` callables.
private struct MemorySheet: View {
	let session: ChatSession?
	let enabled: Bool
	@Environment(\.dismiss) private var dismiss
	@State private var text: String?
	@State private var draft = ""
	@State private var error: String?
	@State private var isSaving = false

	private var canSave: Bool {
		enabled && text != nil && draft != text && !isSaving
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					if !enabled {
						Text("Memory is off for this agent.").foregroundStyle(.secondary)
					} else if text != nil {
						TextField("Memory", text: $draft, prompt: Text("Nothing yet."), axis: .vertical)
							.lineLimit(6...20)
							.disabled(isSaving)
					} else if error == nil {
						ProgressView()
					}
					if let error {
						Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
					}
				} header: {
					Text("Memory")
				} footer: {
					Text("What this agent keeps about you across conversations. Only you see it. Edits reach the agent with your next message.")
				}
			}
			.formStyle(.grouped)
			.navigationTitle("Your Memory")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done") { dismiss() }
				}
				if enabled {
					ToolbarItem(placement: .confirmationAction) {
						Button("Save") { Task { await save() } }
							.disabled(!canSave)
							.keyboardShortcut("s")
					}
				}
			}
			.task(id: enabled) {
				guard enabled, text == nil else { return }
				do {
					guard let session else { throw ChatError.notConnected }
					let memory = try await session.call("getMemory").string ?? ""
					text = memory
					draft = memory
				} catch {
					self.error = error.localizedDescription
				}
			}
		}
	}

	private func save() async {
		isSaving = true
		defer { isSaving = false }
		do {
			let saved = try await session?.call("setMemory", [.string(draft)])
			let updated = saved?.string ?? draft
			text = updated
			draft = updated
			error = nil
		} catch {
			self.error = error.localizedDescription
		}
	}
}

extension Array {
	fileprivate subscript(safe index: Int) -> Element? {
		indices.contains(index) ? self[index] : nil
	}
}
