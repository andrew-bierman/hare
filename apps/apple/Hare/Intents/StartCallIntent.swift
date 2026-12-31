import AVFAudio
import AppIntents
import HareKit
#if os(iOS)
	import UIKit
#endif

/// "Call Assistant in Hare": a voice call started by asking Siri, from Shortcuts, or from the Action button.
struct StartCallIntent: AppIntent {
	static let title: LocalizedStringResource = "Start Voice Call"
	static let description = IntentDescription(
		"Starts a voice call with one of your agents. Without an agent, it calls the one you spoke to last.")
	#if os(iOS)
		/// CallKit shows the call and runs its audio, so a locked phone in a pocket or a car needn't open the app.
		static let openAppWhenRun = false

		@available(iOS 26.0, *)
		static var supportedModes: IntentModes { [.background, .foreground(.dynamic)] }
	#else
		/// The call needs the app's audio session and its call screen.
		static let openAppWhenRun = true
	#endif

	@Parameter(title: "Agent")
	var agent: AgentEntity?

	static var parameterSummary: some ParameterSummary {
		Summary("Call \(\.$agent)")
	}

	@MainActor
	func perform() async throws -> some IntentResult {
		let model = HareApp.model
		// Siri can launch the app straight into this, before any window has restored the sign-in.
		if !model.isSignedIn { await model.restore() }
		let hasConsent = UserDefaults.standard.bool(forKey: AIDataSharingConsent.acknowledgedKey)
		if let blocker = model.handsFreeBlocker(hasConsent: hasConsent) { throw StartCallError(blocker) }
		let wanted = agent.flatMap { entity in model.agents.first { $0.id == entity.id } }
		if agent != nil, wanted == nil { throw StartCallError.agentNotFound }
		guard let target = wanted ?? model.handsFreeMenu().preferred else { throw StartCallError(.noAgents) }
		guard target.isCallable else { throw StartCallError.agentPaused(target.name) }
		#if ENABLE_CARPLAY && canImport(CarPlay)
			if #available(iOS 26.4, *), let car = CarPlaySceneDelegate.connected {
				car.startCall(with: target)
				return .result()
			}
		#endif
		#if os(iOS)
			if await needsForeground(model) { try await openApp() }
		#endif
		model.startCall(with: target, allowBargeIn: HandsFreeCall.allowBargeIn)
		// Stay until the call is up, so a launch in the background isn't suspended half way.
		let voice = model.activeCall?.session
		await voice?.waitUntilStarted()
		if voice?.phase == .idle, let error = voice?.errorText { throw StartCallError.failed(error) }
		return .result()
	}

	#if os(iOS)
		/// Without CallKit, before the microphone is allowed, or on a locked phone that may not be called from,
		/// a call can only start with the app on screen.
		@MainActor
		private func needsForeground(_ model: AppModel) async -> Bool {
			guard UIApplication.shared.applicationState != .active else { return false }
			// Protected data is unavailable once the phone has locked; opening the app makes iOS ask to unlock.
			if !UIApplication.shared.isProtectedDataAvailable,
				!UserDefaults.standard.bool(forKey: HandsFreeCall.lockedCallsKey)
			{
				return true
			}
			if AVAudioApplication.shared.recordPermission != .granted || model.isDemoMode { return true }
			return await !CallKitCall.isAvailable()
		}

		@MainActor
		private func openApp() async throws {
			if #available(iOS 26.0, *) {
				try await continueInForeground(alwaysConfirm: false)
			} else {
				try await requestToContinueInForeground()
			}
		}
	#endif
}

#if os(iOS)
	/// How iOS 18 opens the app from a running intent; `supportedModes` covers iOS 26.
	@available(iOS, deprecated: 26.0)
	extension StartCallIntent: ForegroundContinuableIntent {}
#endif

/// One of the selected organization's agents, as Siri and Shortcuts name it.
struct AgentEntity: AppEntity {
	static let typeDisplayRepresentation: TypeDisplayRepresentation = "Agent"
	static let defaultQuery = AgentQuery()

	let id: String
	let name: String

	var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

	init(_ agent: Agent) {
		id = agent.id
		name = agent.name
	}
}

struct AgentQuery: EntityStringQuery {
	@MainActor
	private func agents() async -> [Agent] {
		let model = HareApp.model
		if !model.isSignedIn { await model.restore() }
		return model.agents.filter(\.isCallable)
	}

	func entities(for identifiers: [AgentEntity.ID]) async throws -> [AgentEntity] {
		let wanted = Set(identifiers)
		return await agents().filter { wanted.contains($0.id) }.map(AgentEntity.init)
	}

	func entities(matching string: String) async throws -> [AgentEntity] {
		await agents().filter { $0.name.localizedCaseInsensitiveContains(string) }.map(AgentEntity.init)
	}

	func suggestedEntities() async throws -> [AgentEntity] {
		await agents().map(AgentEntity.init)
	}
}

enum StartCallError: Error, CustomLocalizedStringResourceConvertible, Equatable {
	case blocked(HandsFreeCall.Blocker)
	case agentNotFound
	case agentPaused(String)
	case failed(String)

	init(_ blocker: HandsFreeCall.Blocker) { self = .blocked(blocker) }

	var localizedStringResource: LocalizedStringResource {
		switch self {
		case .blocked(let blocker): "\(blocker.titles[0])"
		case .agentNotFound: "That agent isn’t in this organization."
		case .agentPaused(let name): "\(name) is paused."
		case .failed(let message): "\(message)"
		}
	}
}

struct HareShortcuts: AppShortcutsProvider {
	static var appShortcuts: [AppShortcut] {
		AppShortcut(
			intent: StartCallIntent(),
			phrases: [
				"Call \(\.$agent) in \(.applicationName)",
				"Talk to \(\.$agent) in \(.applicationName)",
				"Start a \(.applicationName) call",
				"Talk to \(.applicationName)",
			],
			shortTitle: "Start Voice Call",
			systemImageName: "phone.fill"
		)
	}
}
