@preconcurrency import AuthenticationServices
import Foundation
import HareKit
import HareUI
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Sign-in with GitHub through hare-web in an `ASWebAuthenticationSession` (SwiftUI's
/// `WebAuthenticationSession`), or with Apple natively through `ASAuthorizationController`.
/// Both end in hare-web's `hare-apple` OAuth flow, returning to the app on `hare://oauth/callback`.
struct SignInView: View {
	@Environment(AppModel.self) private var model
	@Environment(\.webAuthenticationSession) private var webAuthenticationSession
	@ScaledMetric(relativeTo: .body) private var signInButtonWidth: CGFloat = 280
	@ScaledMetric(relativeTo: .body) private var signInButtonHeight: CGFloat = 44

	var body: some View {
		ContentUnavailableView {
			Label("Hare", systemImage: "hare")
		} description: {
			VStack(spacing: HareSpacing.sm) {
				Text("Sign in to chat with your organization's agents.")
				if let error = model.errorMessage {
					HareInlineErrorView(error)
						.frame(maxWidth: 360)
				}
			}
		} actions: {
			VStack(spacing: 12) {
				if model.isSigningIn {
					HStack(spacing: HareSpacing.xs) {
						ProgressView()
							.controlSize(.small)
						Text("Signing in…")
							.font(HareTypography.footnote)
							.foregroundStyle(.secondary)
					}
					.accessibilityElement(children: .combine)
				}
				AppleSignInButton { result in
					switch result {
					case .success(let credential):
						Task { await model.signInWithApple(credential) }
					case .failure(let error):
						model.signInWithAppleFailed(error)
					}
				}
				// A fixed height: iPadOS 26 offers the actions a huge one, and a minimum alone takes all of it.
				.frame(maxWidth: signInButtonWidth)
				.frame(height: signInButtonHeight)
				.accessibilityLabel("Sign in with Apple")
				.disabled(model.isSigningIn)

				GitHubSignInButton {
					let session = webAuthenticationSession
					Task {
						await model.signIn { url, scheme in
							try await session.authenticate(using: url, callbackURLScheme: scheme)
						}
					}
				}
				.frame(maxWidth: signInButtonWidth)
				.frame(height: signInButtonHeight)
				.disabled(model.isSigningIn)

				Button("Try Demo") {
					Task { await model.enterDemoMode() }
				}
				.buttonStyle(.bordered)
				.disabled(model.isSigningIn)
				.accessibilityHint("Explores Hare in read-only demo mode without signing in")
				.accessibilityIdentifier("tryDemoButton")
			}
			VStack(spacing: HareSpacing.xs) {
				Text(
					"Chat and voice data may be sent to third-party AI providers, subject to their terms and privacy policies."
				)
				.font(HareTypography.footnote)
				.foregroundStyle(.secondary)
				.multilineTextAlignment(.center)
				Link("Privacy Policy", destination: model.webURL.appending(path: "privacy"))
					.font(HareTypography.footnote)
					.accessibilityHint("Opens the Hare privacy policy in your browser")
			}
			.padding(.top, HareSpacing.sm)
			.frame(maxWidth: 360)
		}
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.sensoryFeedback(.error, trigger: model.errorMessage) { _, message in
			message != nil
		}
		.sensoryFeedback(.selection, trigger: model.isSigningIn) { _, isSigningIn in
			isSigningIn
		}
	}
}

/// GitHub sign-in button styled to match `ASAuthorizationAppleIDButton` geometry, typography, and contrast.
private struct GitHubSignInButton: View {
	let action: () -> Void

	var body: some View {
		Button(action: action) {
			HStack(spacing: HareSpacing.sm) {
				GitHubMarkIcon()
				Text("Sign in with GitHub")
					.font(HareTypography.headline)
					// Apple's button above shrinks its label the same way.
					.lineLimit(1)
					.minimumScaleFactor(0.5)
			}
			.padding(.horizontal, HareSpacing.sm)
			.frame(maxWidth: .infinity, maxHeight: .infinity)
		}
		.buttonStyle(GitHubSignInButtonStyle())
		.accessibilityLabel("Sign in with GitHub")
		.accessibilityHint("Opens GitHub authentication in a browser sheet")
	}
}

private struct GitHubMarkIcon: View {
	@ScaledMetric(relativeTo: .headline) private var size: CGFloat = 18

	var body: some View {
		GitHubMark()
			.frame(width: size, height: size)
			.accessibilityHidden(true)
	}
}

private struct GitHubSignInButtonStyle: ButtonStyle {
	@Environment(\.colorScheme) private var colorScheme
	@Environment(\.isEnabled) private var isEnabled

	func makeBody(configuration: Configuration) -> some View {
		let shape = RoundedRectangle(cornerRadius: HareRadius.sm, style: .continuous)
		configuration.label
			.foregroundStyle(colorScheme == .dark ? HareColors.label : .white)
			.background(
				colorScheme == .dark ? HareColors.secondaryBackground : HareColors.label,
				in: shape
			)
			.overlay {
				if colorScheme == .dark {
					shape.strokeBorder(HareColors.separator, lineWidth: 1)
				}
			}
			.opacity(isEnabled ? (configuration.isPressed ? 0.82 : 1.0) : 0.5)
	}
}

private struct GitHubMark: Shape {
	func path(in rect: CGRect) -> Path {
		// Standard 24x24 GitHub Octocat mark scaled to `rect`.
		let sx = rect.width / 24
		let sy = rect.height / 24
		var path = Path()
		path.move(to: CGPoint(x: 12 * sx, y: 2 * sy))
		path.addCurve(
			to: CGPoint(x: 2 * sx, y: 12.26 * sy),
			control1: CGPoint(x: 6.48 * sx, y: 2 * sy),
			control2: CGPoint(x: 2 * sx, y: 6.59 * sy))
		path.addCurve(
			to: CGPoint(x: 8.84 * sx, y: 22 * sy),
			control1: CGPoint(x: 2 * sx, y: 16.79 * sy),
			control2: CGPoint(x: 4.86 * sx, y: 20.64 * sy))
		path.addCurve(
			to: CGPoint(x: 9.5 * sx, y: 21.33 * sy),
			control1: CGPoint(x: 9.34 * sx, y: 22.09 * sy),
			control2: CGPoint(x: 9.5 * sx, y: 21.77 * sy))
		path.addLine(to: CGPoint(x: 9.5 * sx, y: 19.31 * sy))
		path.addCurve(
			to: CGPoint(x: 6.67 * sx, y: 18.08 * sy),
			control1: CGPoint(x: 6.73 * sx, y: 19.93 * sy),
			control2: CGPoint(x: 6.14 * sx, y: 18.08 * sy))
		path.addCurve(
			to: CGPoint(x: 5.56 * sx, y: 16.62 * sy),
			control1: CGPoint(x: 6.22 * sx, y: 16.92 * sy),
			control2: CGPoint(x: 5.56 * sx, y: 16.62 * sy))
		path.addCurve(
			to: CGPoint(x: 5.47 * sx, y: 16.21 * sy),
			control1: CGPoint(x: 4.65 * sx, y: 16 * sy),
			control2: CGPoint(x: 5.63 * sx, y: 16.21 * sy))
		path.addCurve(
			to: CGPoint(x: 7 * sx, y: 17.26 * sy),
			control1: CGPoint(x: 6.47 * sx, y: 16.29 * sy),
			control2: CGPoint(x: 7 * sx, y: 17.26 * sy))
		path.addCurve(
			to: CGPoint(x: 9.54 * sx, y: 18.1 * sy),
			control1: CGPoint(x: 7.89 * sx, y: 18.82 * sy),
			control2: CGPoint(x: 9.34 * sx, y: 18.37 * sy))
		path.addCurve(
			to: CGPoint(x: 10.17 * sx, y: 16.71 * sy),
			control1: CGPoint(x: 9.63 * sx, y: 17.45 * sy),
			control2: CGPoint(x: 9.89 * sx, y: 17.01 * sy))
		path.addCurve(
			to: CGPoint(x: 5.64 * sx, y: 11.71 * sy),
			control1: CGPoint(x: 7.95 * sx, y: 16.45 * sy),
			control2: CGPoint(x: 5.64 * sx, y: 15.58 * sy))
		path.addCurve(
			to: CGPoint(x: 6.7 * sx, y: 8.6 * sy),
			control1: CGPoint(x: 5.64 * sx, y: 10.61 * sy),
			control2: CGPoint(x: 6.02 * sx, y: 9.61 * sy))
		path.addCurve(
			to: CGPoint(x: 6.8 * sx, y: 5.53 * sy),
			control1: CGPoint(x: 6.59 * sx, y: 8.33 * sy),
			control2: CGPoint(x: 6.24 * sx, y: 7.25 * sy))
		path.addCurve(
			to: CGPoint(x: 9.55 * sx, y: 6.6 * sy),
			control1: CGPoint(x: 6.8 * sx, y: 5.53 * sy),
			control2: CGPoint(x: 7.66 * sx, y: 5.25 * sy))
		path.addCurve(
			to: CGPoint(x: 12 * sx, y: 6.27 * sy),
			control1: CGPoint(x: 10.36 * sx, y: 6.37 * sy),
			control2: CGPoint(x: 11.18 * sx, y: 6.27 * sy))
		path.addCurve(
			to: CGPoint(x: 14.45 * sx, y: 6.6 * sy),
			control1: CGPoint(x: 12.82 * sx, y: 6.27 * sy),
			control2: CGPoint(x: 13.64 * sx, y: 6.37 * sy))
		path.addCurve(
			to: CGPoint(x: 17.2 * sx, y: 5.53 * sy),
			control1: CGPoint(x: 16.34 * sx, y: 5.25 * sy),
			control2: CGPoint(x: 17.2 * sx, y: 5.53 * sy))
		path.addCurve(
			to: CGPoint(x: 17.3 * sx, y: 8.6 * sy),
			control1: CGPoint(x: 17.76 * sx, y: 7.25 * sy),
			control2: CGPoint(x: 17.41 * sx, y: 8.33 * sy))
		path.addCurve(
			to: CGPoint(x: 18.36 * sx, y: 11.71 * sy),
			control1: CGPoint(x: 17.98 * sx, y: 9.61 * sy),
			control2: CGPoint(x: 18.36 * sx, y: 10.61 * sy))
		path.addCurve(
			to: CGPoint(x: 13.82 * sx, y: 16.7 * sy),
			control1: CGPoint(x: 18.36 * sx, y: 15.59 * sy),
			control2: CGPoint(x: 16.04 * sx, y: 16.45 * sy))
		path.addCurve(
			to: CGPoint(x: 14.5 * sx, y: 18.59 * sy),
			control1: CGPoint(x: 14.17 * sx, y: 17.01 * sy),
			control2: CGPoint(x: 14.5 * sx, y: 17.63 * sy))
		path.addLine(to: CGPoint(x: 14.5 * sx, y: 21.33 * sy))
		path.addCurve(
			to: CGPoint(x: 15.16 * sx, y: 22 * sy),
			control1: CGPoint(x: 14.5 * sx, y: 21.77 * sy),
			control2: CGPoint(x: 14.67 * sx, y: 22.09 * sy))
		path.addCurve(
			to: CGPoint(x: 22 * sx, y: 12.26 * sy),
			control1: CGPoint(x: 19.14 * sx, y: 20.64 * sy),
			control2: CGPoint(x: 22 * sx, y: 16.79 * sy))
		path.addCurve(
			to: CGPoint(x: 12 * sx, y: 2 * sy),
			control1: CGPoint(x: 22 * sx, y: 6.59 * sy),
			control2: CGPoint(x: 17.52 * sx, y: 2 * sy))
		path.closeSubpath()
		return path
	}
}

/// The native `ASAuthorizationAppleIDButton`, running an `ASAuthorizationAppleIDProvider` request.
private struct AppleSignInButton: View {
	let onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void

	var body: some View {
		AppleIDButtonRepresentable(onCompletion: onCompletion)
	}
}

#if canImport(UIKit)
	private struct AppleIDButtonRepresentable: UIViewRepresentable {
		let onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void
		@Environment(\.isEnabled) private var isEnabled

		func makeCoordinator() -> AppleSignInCoordinator {
			AppleSignInCoordinator(onCompletion: onCompletion)
		}

		func makeUIView(context: Context) -> ASAuthorizationAppleIDButton {
			let button = ASAuthorizationAppleIDButton(type: .signIn, style: .black)
			context.coordinator.anchorView = button
			button.addTarget(
				context.coordinator, action: #selector(AppleSignInCoordinator.start(_:)), for: .touchUpInside)
			return button
		}

		func updateUIView(_ button: ASAuthorizationAppleIDButton, context: Context) {
			context.coordinator.onCompletion = onCompletion
			context.coordinator.anchorView = button
			button.isEnabled = isEnabled
		}
	}
#elseif canImport(AppKit)
	private struct AppleIDButtonRepresentable: NSViewRepresentable {
		let onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void
		@Environment(\.isEnabled) private var isEnabled

		func makeCoordinator() -> AppleSignInCoordinator {
			AppleSignInCoordinator(onCompletion: onCompletion)
		}

		func makeNSView(context: Context) -> ASAuthorizationAppleIDButton {
			let button = ASAuthorizationAppleIDButton(type: .signIn, style: .black)
			context.coordinator.anchorView = button
			button.target = context.coordinator
			button.action = #selector(AppleSignInCoordinator.start(_:))
			return button
		}

		func updateNSView(_ button: ASAuthorizationAppleIDButton, context: Context) {
			context.coordinator.onCompletion = onCompletion
			context.coordinator.anchorView = button
			button.isEnabled = isEnabled
		}
	}
#endif

/// Starts the system Sign in with Apple request and hands back the identity token plus its nonce.
@MainActor
private final class AppleSignInCoordinator: NSObject, ASAuthorizationControllerDelegate,
	ASAuthorizationControllerPresentationContextProviding {

	var onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void
	weak var anchorView: ASAuthorizationAppleIDButton?
	private var controller: ASAuthorizationController?
	private var pendingNonce: String?

	init(onCompletion: @escaping @MainActor (Result<AppleSignInCredential, any Error>) -> Void) {
		self.onCompletion = onCompletion
	}

	@objc func start(_ sender: Any?) {
		guard controller == nil else { return }
		let nonce = AppleSignIn.makeNonce()
		pendingNonce = nonce
		let request = ASAuthorizationAppleIDProvider().createRequest()
		request.requestedScopes = [.fullName, .email]
		request.nonce = AppleSignIn.hashedNonce(nonce)
		let controller = ASAuthorizationController(authorizationRequests: [request])
		controller.delegate = self
		controller.presentationContextProvider = self
		self.controller = controller
		controller.performRequests()
	}

	func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
		if let window = anchorView?.window {
			return window
		}
		#if canImport(UIKit)
			let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
			let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
			return scene?.windows.first(where: \.isKeyWindow) ?? scene?.windows.first
				?? UIWindow(frame: .zero)
		#elseif canImport(AppKit)
			return NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: \.isVisible)
				?? NSWindow(contentRect: .zero, styleMask: [], backing: .buffered, defer: false)
		#endif
	}

	func authorizationController(
		controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
	) {
		let nonce = pendingNonce
		self.controller = nil
		pendingNonce = nil
		guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
			onCompletion(.failure(SignInError.tokenRequestFailed("Apple did not return an Apple ID credential")))
			return
		}
		guard let tokenData = credential.identityToken,
			let token = String(data: tokenData, encoding: .utf8), !token.isEmpty
		else {
			onCompletion(.failure(SignInError.tokenRequestFailed("Apple did not return an identity token")))
			return
		}
		onCompletion(
			.success(
				AppleSignInCredential(
					identityToken: token,
					authorizationCode: credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) },
					nonce: nonce,
					email: credential.email,
					firstName: credential.fullName?.givenName,
					lastName: credential.fullName?.familyName)))
	}

	func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
		self.controller = nil
		pendingNonce = nil
		onCompletion(.failure(AppleSignIn.mappedError(error)))
	}
}

#Preview {
	SignInView()
		.environment(AppModel(client: StubHareClient()))
}
