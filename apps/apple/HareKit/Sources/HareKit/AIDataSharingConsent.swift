/// The third-party AI data-sharing notice. Nothing is sent to an agent from a device until the member agrees there.
public enum AIDataSharingConsent {
	/// UserDefaults/@AppStorage key set only after the member explicitly agrees.
	public static let acknowledgedKey = "HareAIDataSharingAcknowledged"

	public static let disclosure =
		"To answer your messages and run voice calls, Hare sends the messages you type, the audio of your voice calls, and the conversation context to third-party AI providers that process them to generate replies and speech: Cloudflare, and the company whose model your agent uses, such as OpenAI, Anthropic, Google or MiniMax."
	public static let providerTerms =
		"Those providers handle your data under their own terms and privacy policies, which Hare does not control."
}
