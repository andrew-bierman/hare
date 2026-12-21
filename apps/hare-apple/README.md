# Hare for iPhone, iPad and Mac

One SwiftUI app for iOS, iPadOS and macOS (`docs/revamp/03-m1-plan.md` §6b, units S0–S5). Stock SwiftUI at
defaults, no custom styling. `Hare/` holds the views; `HareKit/` (a local Swift package) holds models, the client
and app state, with the tests.

Sign-in is GitHub through hare-web's OAuth provider: `ASWebAuthenticationSession` opens
`/api/auth/oauth2/authorize` (public client `hare-apple`, PKCE S256, callback `hare://oauth/callback`), the code
is exchanged for a JWT access token and a refresh token, and both live in the Keychain. `APIClient` calls
`/api/v1` with the access token as bearer. Its types mirror `packages/definition/schema/api-v1.schema.json`;
`ContractTests` checks them against that file. To sign in against a local hare-web, set `HARE_BASE_URL` in the
scheme's environment to its `BETTER_AUTH_URL`.

Chat (S2) talks to the agent WebSocket directly (`docs/revamp/05-client-protocol.md`): `ChatSession` opens
`URLSessionChatSocket` with a fresh connect token on every connect and reconnect, and `MessageStreamReducer`
turns the streamed AI SDK chunks into `UIMessage` parts, as `ai`'s `processUIMessageStream` does. Parts the app
doesn't know render as raw JSON. `ProtocolFixtureTests` replays the frames recorded from real HareChat turns
in `apps/hare-agents/test/fixtures/protocol`.

Voice (S3) is `agents/voice` protocol v1 on a second socket to the same agent, with its own connect token.
The call button shows only when `getSettings` says the agent's voice is on. `VoiceSession` sends the
microphone as PCM16 mono 16 kHz (`AVAudioEngine` with voice processing for echo cancellation, and the
`voiceChat` audio session mode on iOS, resampled by `LinearResampler`), plays the agent's speech through
`AVAudioPlayerNode` in the format `audio_config` names (pcm16 directly; mp3, which HareChat sends today,
through `AVAudioFile`), and interrupts the agent when you talk over it. `VoiceFixtureTests` replays the
recorded call in `fixtures/protocol/voice.json`.

## Build and test (headless, Xcode 16+)

```sh
cd apps/hare-apple

# Unit tests (HareKit)
swift test --package-path HareKit

# iOS Simulator
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

# macOS
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build
```

Open `Hare.xcodeproj` in Xcode to run it. The project carries no signing team; pick your own in Xcode to run on a
device. The app is not in CI yet (S1 adds a macOS job).
