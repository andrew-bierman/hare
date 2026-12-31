#if os(iOS)
	import AVFoundation
	@preconcurrency import CallKit
	import StoreKit

	/// One outgoing call in CallKit: the system shows it as a phone call and owns the audio session.
	@MainActor
	public final class CallKitCall: SystemCall {
		fileprivate let id = UUID()
		private let agentName: String
		fileprivate weak var voice: VoiceSession?
		/// Whether CallKit accepted the call and hasn't been told it is over.
		private var isPlaced = false
		private var isOver = false
		private var isMuted = false
		private var activation: CheckedContinuation<Bool, Never>?

		public init(agentName: String) {
			self.agentName = agentName
		}

		public static func isAvailable() async -> Bool {
			let storefront = await Storefront.current?.countryCode
			return HandsFreeCall.allowsCallKit(region: Locale.current.region?.identifier, storefront: storefront)
		}

		public func begin(_ voice: VoiceSession) async -> Bool {
			guard await Self.isAvailable(), !isOver else { return false }
			self.voice = voice
			let center = CallKitCenter.shared
			center.call = self
			let start = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: agentName))
			do {
				try await center.controller.requestTransaction(with: start)
			} catch {
				abandon()
				return false
			}
			isPlaced = true
			// Hung up while CallKit was taking the call.
			if isOver {
				requestEnd()
				return false
			}
			if center.isAudioActive { return true }
			let timeout = Task {
				try await Task.sleep(for: .seconds(5))
				finishActivation(false)
			}
			defer { timeout.cancel() }
			let active = await withCheckedContinuation { activation = $0 }
			// No audio session from the system: drop its call and let the app run the audio.
			if !active, !isOver {
				abandon()
				requestEnd()
			}
			return active
		}

		public func connected() {
			guard isPlaced else { return }
			CallKitCenter.shared.provider.reportOutgoingCall(with: id, connectedAt: nil)
		}

		public func setMuted(_ muted: Bool) {
			guard isPlaced, muted != isMuted else { return }
			isMuted = muted
			request(CXSetMutedCallAction(call: id, muted: muted))
		}

		public func end(byRemote: Bool) {
			guard !isOver else { return }
			isOver = true
			finishActivation(false)
			guard isPlaced else { return }
			abandon()
			if byRemote {
				isPlaced = false
				CallKitCenter.shared.provider.reportCall(with: id, endedAt: nil, reason: .remoteEnded)
			} else {
				requestEnd()
			}
		}

		/// Stops listening to CallKit for this call.
		private func abandon() {
			if CallKitCenter.shared.call === self { CallKitCenter.shared.call = nil }
		}

		private func requestEnd() {
			isPlaced = false
			request(CXEndCallAction(call: id))
		}

		private func request(_ action: CXCallAction) {
			let controller = CallKitCenter.shared.controller
			// A refusal means the system no longer has the call, which leaves nothing to do.
			Task { try? await controller.requestTransaction(with: action) }
		}

		private func finishActivation(_ active: Bool) {
			activation?.resume(returning: active)
			activation = nil
		}

		// MARK: - From the system

		fileprivate func audioActivated() {
			finishActivation(true)
			voice?.audioSessionActivated()
		}

		fileprivate func systemMuted(_ muted: Bool) {
			isMuted = muted
			voice?.setMuted(muted)
		}

		/// Hung up from the lock screen, the car or a headset, or CallKit reset.
		fileprivate func systemEnded() {
			isOver = true
			isPlaced = false
			finishActivation(false)
			abandon()
			voice?.hangUp()
		}
	}

	/// The app's one `CXProvider`, made on the first call. CallKit calls its delegate on the main queue.
	@MainActor
	private final class CallKitCenter: NSObject, @preconcurrency CXProviderDelegate {
		static let shared = CallKitCenter()

		let provider: CXProvider
		let controller = CXCallController()
		var call: CallKitCall?
		private(set) var isAudioActive = false

		override private init() {
			let configuration = CXProviderConfiguration()
			configuration.maximumCallGroups = 1
			configuration.maximumCallsPerCallGroup = 1
			configuration.supportedHandleTypes = [.generic]
			// Calling back from Recents isn't handled, and agent names stay out of the Phone app.
			configuration.includesCallsInRecents = false
			provider = CXProvider(configuration: configuration)
			super.init()
			provider.setDelegate(self, queue: nil)
		}

		private func call(for action: CXCallAction) -> CallKitCall? {
			call?.id == action.callUUID ? call : nil
		}

		func providerDidReset(_ provider: CXProvider) {
			isAudioActive = false
			call?.systemEnded()
		}

		func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
			do {
				try EngineVoiceAudio.configureSession()
			} catch {
				action.fail()
				return
			}
			action.fulfill()
			let update = CXCallUpdate()
			update.remoteHandle = action.handle
			update.localizedCallerName = action.handle.value
			update.hasVideo = false
			update.supportsHolding = false
			update.supportsGrouping = false
			update.supportsUngrouping = false
			update.supportsDTMF = false
			provider.reportCall(with: action.callUUID, updated: update)
			provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
		}

		func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
			call(for: action)?.systemEnded()
			action.fulfill()
		}

		func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
			call(for: action)?.systemMuted(action.isMuted)
			action.fulfill()
		}

		func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
			isAudioActive = true
			call?.audioActivated()
		}

		func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
			isAudioActive = false
		}
	}
#endif
