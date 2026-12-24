import AuthenticationServices
import HareKit
import SwiftUI

/// GitHub sign-in through hare-web in an `ASWebAuthenticationSession` (SwiftUI's
/// `WebAuthenticationSession`), returning to the app on `hare://oauth/callback`.
struct SignInView: View {
	@Environment(AppModel.self) private var model
	@Environment(\.webAuthenticationSession) private var webAuthenticationSession

	var body: some View {
		ContentUnavailableView {
			Label("Hare", systemImage: "hare")
		} description: {
			Text("Sign in to chat with your organization's agents.")
			if let error = model.errorMessage {
				Text(error).foregroundStyle(.red)
			}
		} actions: {
			Button("Sign In with GitHub") {
				let session = webAuthenticationSession
				Task {
					await model.signIn { url, scheme in
						try await session.authenticate(using: url, callbackURLScheme: scheme)
					}
				}
			}
			.buttonStyle(.borderedProminent)
			.disabled(model.isSigningIn)
			VStack(spacing: 6) {
				Text(
					"Chat and voice data may be sent to third-party AI providers, subject to their terms and privacy policies."
				)
				.font(.footnote)
				.foregroundStyle(.secondary)
				.multilineTextAlignment(.center)
				Link("Privacy Policy", destination: model.webURL.appending(path: "privacy"))
					.font(.footnote)
			}
			.padding(.top, 8)
			.frame(maxWidth: 360)
		}
	}
}

#Preview {
	SignInView()
		.environment(AppModel(client: StubHareClient()))
}
