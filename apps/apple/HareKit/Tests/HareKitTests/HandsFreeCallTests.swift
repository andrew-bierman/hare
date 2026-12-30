import Foundation
import Testing

@testable import HareKit

@MainActor
struct HandsFreeCallTests {
	private func agent(_ id: String, _ status: Agent.Status = .active) -> Agent {
		Agent(id: id, name: id.capitalized, templateId: "blank", status: status, modelId: nil)
	}

	@Test func bargeInStaysOffInTheCar() {
		#expect(!HandsFreeCall.allowBargeIn)
	}

	@Test func recentCallsAreNewestFirstWithoutRepeats() {
		var recent = RecentCalls()
		recent.note("a")
		recent.note("b")
		recent.note("a")
		#expect(recent.agentIDs == ["a", "b"])
	}

	@Test func recentCallsDropTheOldestPastCapacity() {
		var recent = RecentCalls()
		for index in 0..<(RecentCalls.capacity + 3) { recent.note("agent\(index)") }
		#expect(recent.agentIDs.count == RecentCalls.capacity)
		#expect(recent.agentIDs.first == "agent\(RecentCalls.capacity + 2)")
		#expect(!recent.agentIDs.contains("agent0"))
	}

	@Test func menuListsRecentCallableAgentsThenEveryAgent() {
		let agents = [agent("a"), agent("b", .suspended), agent("c"), agent("d")]
		let menu = HandsFreeCall.Menu(agents: agents, recentIDs: ["c", "gone", "b", "a"])

		#expect(menu.recent.map(\.id) == ["c", "a"])
		#expect(menu.all.map(\.id) == ["a", "b", "c", "d"])
		#expect(menu.preferred?.id == "c")
	}

	@Test func menuPrefersTheFirstCallableAgentBeforeAnyCall() {
		let menu = HandsFreeCall.Menu(agents: [agent("a", .suspended), agent("b")], recentIDs: [])
		#expect(menu.recent.isEmpty)
		#expect(menu.preferred?.id == "b")
		#expect(HandsFreeCall.Menu(agents: [agent("a", .suspended)], recentIDs: []).preferred == nil)
	}

	@Test func menuKeepsBothSectionsWithinTheCarsRowLimit() {
		let agents = (0..<20).map { agent("agent\($0)") }
		let menu = HandsFreeCall.Menu(agents: agents, recentIDs: agents.reversed().map(\.id), limit: 12)

		#expect(menu.recent.count == HandsFreeCall.recentLimit)
		#expect(menu.recent.count + menu.all.count == 12)
		#expect(HandsFreeCall.Menu(agents: agents, recentIDs: agents.map(\.id), limit: 2).recent.count == 2)
		#expect(HandsFreeCall.Menu(agents: agents, recentIDs: agents.map(\.id), limit: 2).all.isEmpty)
	}

	@Test func stateFollowsTheCall() {
		typealias State = HandsFreeCall.State
		#expect(State(phase: .idle, status: .idle, isMuted: false) == nil)
		#expect(State(phase: .requestingMicrophone, status: .idle, isMuted: false) == .connecting)
		#expect(State(phase: .connecting, status: .idle, isMuted: true) == .connecting)
		#expect(State(phase: .inCall, status: .idle, isMuted: false) == .listening)
		#expect(State(phase: .inCall, status: .listening, isMuted: false) == .listening)
		#expect(State(phase: .inCall, status: .thinking, isMuted: false) == .thinking)
		#expect(State(phase: .inCall, status: .speaking, isMuted: false) == .speaking)
		#expect(State(phase: .inCall, status: .listening, isMuted: true) == .muted)
		#expect(State(phase: .inCall, status: .thinking, isMuted: true) == .muted)
	}

	@Test func aReplyStaysInterruptibleWhileMuted() {
		let state = HandsFreeCall.State(phase: .inCall, status: .speaking, isMuted: true)
		#expect(state == .speaking)
		#expect(state?.actions == [.interrupt, .end])
	}

	@Test func everyStateFitsTheCarsVoiceScreen() {
		// CarPlay's voice control template: at most five states, two action buttons each.
		#expect(HandsFreeCall.State.allCases.count <= 5)
		for state in HandsFreeCall.State.allCases {
			#expect(state.actions.count <= 2)
			#expect(state.actions.last == .end)
			#expect(!state.titles(agentName: "Assistant").isEmpty)
		}
		#expect(HandsFreeCall.State.muted.actions == [.unmute, .end])
		#expect(HandsFreeCall.State.listening.actions == [.mute, .end])
		#expect(HandsFreeCall.State.connecting.actions == [.end])
	}

	@Test func noBlockerTellsTheDriverToPickUpThePhone() {
		for blocker in [HandsFreeCall.Blocker.signedOut, .consentMissing, .noAgents] {
			for title in blocker.titles {
				#expect(!title.localizedCaseInsensitiveContains("iPhone"))
				#expect(!title.localizedCaseInsensitiveContains("open "))
			}
			#expect(blocker.titles.count >= 2)
		}
	}

	@Test func aCallIsBlockedUntilSignedInAndAgreed() async {
		let model = AppModel(client: StubHareClient(), cache: SharingLocalCache.inMemory())
		#expect(model.handsFreeBlocker(hasConsent: true) == .signedOut)

		await model.signIn(using: neverCalled)

		#expect(model.handsFreeBlocker(hasConsent: false) == .consentMissing)
		#expect(model.handsFreeBlocker(hasConsent: true) == nil)
	}

	@Test func placingACallMovesItsAgentToTheTopOfRecent() async throws {
		let model = AppModel(client: StubHareClient(), cache: SharingLocalCache.inMemory())
		await model.signIn(using: neverCalled)
		#expect(model.recentCallAgentIDs.isEmpty)
		let first = try #require(model.agents.first)
		let second = try #require(model.agents.last)

		_ = model.voiceSession(for: first)
		_ = model.voiceSession(for: second)

		#expect(model.recentCallAgentIDs == [second.id, first.id])
		#expect(model.handsFreeMenu().preferred?.id == second.id)
		#expect(model.handsFreeMenu().recent.map(\.id) == [second.id, first.id])
	}

	@Test func cabinNoiseDoesNotInterruptAReply() {
		// Half-duplex: with barge-in off the detector reports nothing while a reply plays, however loud the cabin.
		var detector = SpeechDetector(allowBargeIn: HandsFreeCall.allowBargeIn)
		#expect(detector.process(level: 0.9, playing: true, now: 0).isEmpty)
		#expect(detector.process(level: 0.9, playing: true, now: 0.1).isEmpty)
		#expect(detector.process(level: 0.9, playing: false, now: 0.2) == [.startOfSpeech])
	}
}
