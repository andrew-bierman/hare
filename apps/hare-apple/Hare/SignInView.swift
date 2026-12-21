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
		}
	}
}

#Preview {
	SignInView()
		.environment(AppModel(client: StubHareClient()))
}
