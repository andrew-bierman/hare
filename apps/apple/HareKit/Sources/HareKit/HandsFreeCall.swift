import Foundation

/// Voice calls started without looking at the phone: from the car's screen or by asking Siri.
public enum HandsFreeCall {
	/// Automatic barge-in stays off. A car plays the agent through its own speakers and hears the cabin through
	/// its own microphone, so the phone's echo canceller never sees the signal it would have to remove: the
	/// agent's voice comes back as speech and cuts its own reply short. The microphone is therefore closed while
	/// the agent speaks, and the driver interrupts with a button.
	public static let allowBargeIn = false

	/// Whether a call may use CallKit. China doesn't allow it, and App Review rejects apps that show it there.
	public static func allowsCallKit(region: String?, storefront: String?) -> Bool {
		region != "CN" && storefront != "CHN"
	}

	/// UserDefaults/@AppStorage key: whether Siri may start a call on a locked phone. Off until the member says so,
	/// as anyone holding the phone could then talk to an agent and use its tools.
	public static let lockedCallsKey = "hare.allowCallsWhileLocked"

	/// How many agents the car lists under Recent.
	public static let recentLimit = 4

	/// Why a call can't be placed with nobody looking at the phone; nil when it can.
	public enum Blocker: Equatable, Sendable {
		case signedOut, consentMissing, noAgents

		/// Longest first; a car shows the first one that fits. None asks the driver to pick up the phone.
		public var titles: [String] {
			switch self {
			case .signedOut: ["Hare isn’t signed in yet.", "Not signed in"]
			case .consentMissing: ["AI data sharing isn’t agreed to in Hare yet.", "AI data sharing not agreed"]
			case .noAgents: ["This organization has no agents to call.", "No agents"]
			}
		}
	}

	/// The agents a driver can pick from: the ones called most recently, then every agent.
	public struct Menu: Equatable, Sendable {
		public let recent: [Agent]
		public let all: [Agent]

		/// `limit` caps the rows in both sections together; a car shows only so many.
		public init(agents: [Agent], recentIDs: [Agent.ID], limit: Int = .max) {
			let callable = Dictionary(agents.filter(\.isCallable).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
			let recent = Array(recentIDs.compactMap { callable[$0] }.prefix(min(recentLimit, max(0, limit))))
			self.recent = recent
			self.all = Array(agents.prefix(max(0, limit - recent.count)))
		}

		/// The agent a call starts with when none is named: the last one called, else the first that can be.
		public var preferred: Agent? {
			recent.first ?? all.first(where: \.isCallable)
		}
	}

	/// What the car shows for a call. A car's voice screen takes at most five states.
	public enum State: String, CaseIterable, Sendable {
		case connecting, listening, thinking, speaking, muted

		public enum Action: Equatable, Sendable {
			case mute, unmute, interrupt, end
		}

		/// Nil when no call is running.
		public init?(phase: VoiceSession.Phase, status: VoiceStatus, isMuted: Bool) {
			switch phase {
			case .idle: return nil
			case .requestingMicrophone, .connecting: self = .connecting
			case .inCall:
				// A reply plays whether or not the driver is muted, and has to stay interruptible.
				switch status {
				case .speaking: self = .speaking
				case .thinking: self = isMuted ? .muted : .thinking
				case .listening, .idle: self = isMuted ? .muted : .listening
				}
			}
		}

		@MainActor
		public init?(_ voice: VoiceSession) {
			self.init(phase: voice.phase, status: voice.status, isMuted: voice.isMuted)
		}

		/// At most two: a car's voice screen has room for no more.
		public var actions: [Action] {
			switch self {
			case .connecting: [.end]
			case .listening, .thinking: [.mute, .end]
			case .speaking: [.interrupt, .end]
			case .muted: [.unmute, .end]
			}
		}

		/// Longest first.
		public func titles(agentName: String) -> [String] {
			switch self {
			case .connecting: ["Connecting to \(agentName)…", "Connecting…"]
			case .listening: ["Listening"]
			case .thinking: ["Thinking…"]
			case .speaking: ["\(agentName) is speaking", "Speaking"]
			case .muted: ["Muted"]
			}
		}

		public var symbol: String {
			switch self {
			case .connecting: "phone.arrow.up.right"
			case .listening: "waveform"
			case .thinking: "ellipsis"
			case .speaking: "speaker.wave.2"
			case .muted: "mic.slash"
			}
		}
	}
}

extension HandsFreeCall.State.Action {
	public var title: String {
		switch self {
		case .mute: "Mute"
		case .unmute: "Unmute"
		case .interrupt: "Interrupt"
		case .end: "End"
		}
	}

	public var symbol: String {
		switch self {
		case .mute: "mic.fill"
		case .unmute: "mic.slash.fill"
		case .interrupt: "hand.raised.fill"
		case .end: "phone.down.fill"
		}
	}
}

extension Agent {
	public var isCallable: Bool { status != .suspended }
}

/// The agents called most recently, newest first.
public struct RecentCalls: Codable, Equatable, Sendable {
	public static let capacity = 12
	public private(set) var agentIDs: [Agent.ID]

	public init(agentIDs: [Agent.ID] = []) {
		self.agentIDs = agentIDs
	}

	public mutating func note(_ agentID: Agent.ID) {
		agentIDs.removeAll { $0 == agentID }
		agentIDs.insert(agentID, at: 0)
		if agentIDs.count > Self.capacity { agentIDs.removeLast(agentIDs.count - Self.capacity) }
	}
}

extension AppModel {
	/// The selected org's most recently called agents, newest first. Kept on this device.
	public var recentCallAgentIDs: [Agent.ID] {
		guard let orgID = selectedOrgID else { return [] }
		return cache.load(RecentCalls.self, for: .recentCalls(orgID: orgID))?.agentIDs ?? []
	}

	func noteCall(with agent: Agent, orgID: Org.ID) {
		var recent = cache.load(RecentCalls.self, for: .recentCalls(orgID: orgID)) ?? RecentCalls()
		recent.note(agent.id)
		cache.save(recent, for: .recentCalls(orgID: orgID))
	}

	/// What a driver can pick from in the selected org.
	public func handsFreeMenu(limit: Int = .max) -> HandsFreeCall.Menu {
		HandsFreeCall.Menu(agents: agents, recentIDs: recentCallAgentIDs, limit: limit)
	}

	/// Why a hands-free call can't start; `hasConsent` is the member's AI data sharing agreement on this device.
	public func handsFreeBlocker(hasConsent: Bool) -> HandsFreeCall.Blocker? {
		if !isSignedIn { return .signedOut }
		if !hasConsent { return .consentMissing }
		if handsFreeMenu().preferred == nil { return .noAgents }
		return nil
	}
}
