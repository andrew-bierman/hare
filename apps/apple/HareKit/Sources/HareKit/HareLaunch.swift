import Foundation

/// What each app starts with: hare-web's origin and the client for it.
public enum HareLaunch {
	/// `-HareStubData YES` (Debug only) runs on `StubHareClient`'s sample data, for screenshots and UI work.
	/// `-HareStubMcpServers YES` adds connected apps, `-HareStubThread YES` a sample thread, and
	/// `-HareStubDeleteAccountFails YES` refuses deletion. `-HareStubWideThread YES` is a thread of long words,
	/// wide code, a wide table and long tool output.
	/// `-HareStubActivity sample` fills Home with a busy week; `unsupported` acts as a server without activity.
	/// `-HareStubFirstReplyFails YES` fails the first reply in a thread; a retry works.
	/// `-HareStubSlowReply YES` streams each reply over about 12 seconds.
	/// `-HareStubMascot fox` gives the sample agents that mascot instead of the orb, in the finish of
	/// `-HareStubFinish clay` if given.
	public static var client: any HareClient {
		#if DEBUG
			let defaults = UserDefaults.standard
			if defaults.bool(forKey: "HareStubData") {
				var thread: [UIMessage] = if defaults.bool(forKey: "HareStubLongThread") {
					StubHareClient.longSampleThread
				} else if defaults.bool(forKey: "HareStubWideThread") {
					StubHareClient.wideSampleThread
				} else if defaults.bool(forKey: "HareStubThread") {
					StubHareClient.sampleThread
				} else {
					[]
				}
				var initialFrames: [JSONValue] = []
				if defaults.bool(forKey: "HareShowTasks") {
					thread.append(StubHareClient.sampleTaskResultMessage)
					initialFrames = [
						StubHareClient.sampleRunningSubAgentFrame,
						StubHareClient.sampleRunningSubAgentProgressFrame,
					]
				}
				return StubHareClient(
					signedIn: true,
					deleteAccountFails: defaults.bool(forKey: "HareStubDeleteAccountFails"),
					mcpServers: defaults.bool(forKey: "HareStubMcpServers") ? StubHareClient.sampleMcpServers : [],
					activity: defaults.string(forKey: "HareStubActivity").flatMap(StubActivity.init(rawValue:)) ?? .empty,
					firstReplyFails: defaults.bool(forKey: "HareStubFirstReplyFails"),
					repliesSlowly: defaults.bool(forKey: "HareStubSlowReply"),
					thread: thread,
					initialFrames: initialFrames,
					mascot: defaults.string(forKey: "HareStubMascot").map { shape in
						var mascot = PersonaMascot(shape: shape)
						mascot.finish = defaults.string(forKey: "HareStubFinish") ?? mascot.finish
						return mascot
					})
			}
		#endif
		return APIClient(baseURL: baseURL)
	}

	/// Persistent cache scoped by `baseURL`, disabled when running with `-HareStubData YES`.
	public static var cache: any LocalCache {
		#if DEBUG
			if UserDefaults.standard.bool(forKey: "HareStubData") {
				return NoOpLocalCache()
			}
		#endif
		return SharingLocalCache(baseURL: baseURL)
	}

	/// hare-web's origin. Override with the `HARE_BASE_URL` environment variable (Xcode scheme) or user
	/// default to sign in against a local hare-web; it must equal that server's `BETTER_AUTH_URL`.
	public static var baseURL: URL {
		let override = ProcessInfo.processInfo.environment["HARE_BASE_URL"]
			?? UserDefaults.standard.string(forKey: "HARE_BASE_URL")
		return override.flatMap(URL.init(string:)) ?? URL(string: "https://hare.biermancollective.com")!
	}
}
