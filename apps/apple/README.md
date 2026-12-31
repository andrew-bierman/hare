# Hare for iPhone, iPad, Mac, Apple Watch and Apple TV

One SwiftUI app for iOS, iPadOS and macOS, plus small Watch and TV apps on the same `HareKit` (`docs/revamp/03-m1-plan.md` §6b, units S0–S5). Stock SwiftUI at
defaults, no custom styling. `Hare/` holds the views; `HareKit/` (a local Swift package) holds models, the client
and app state, with the tests. [`AGENTS.md`](AGENTS.md) has the native SwiftUI / Apple HIG rules for its views.

Sign-in is GitHub through hare-web's OAuth provider: `ASWebAuthenticationSession` opens
`/api/auth/oauth2/authorize` (public client `hare-apple`, PKCE S256, callback `hare://oauth/callback`), the code
is exchanged for a JWT access token and a refresh token, and both live in the Keychain. `APIClient` calls
`/api/v1` with the access token as bearer. Its types mirror `packages/definition/schema/api-v1.schema.json`;
`ContractTests` checks them against that file. To sign in against a local hare-web, set `HARE_BASE_URL` in the
scheme's environment to its `BETTER_AUTH_URL`.

Sign in with Apple uses `AuthenticationServices` natively: `SignInView` requests an Apple ID credential with a
hashed nonce, sends the identity token to hare-web's `POST /api/auth/sign-in/social` id-token flow, then
completes the same `hare-apple` PKCE exchange so `/api/v1` receives the same bearer tokens. No Apple client id,
client secret or key is stored in the app; hare-web needs `APPLE_CLIENT_ID` and `APPLE_CLIENT_SECRET` (or the
`APPLE_TEAM_ID`/`APPLE_KEY_ID`/`APPLE_PRIVATE_KEY` key trio) plus `APPLE_APP_BUNDLE_IDENTIFIER` matching this
app's bundle id (`com.biermancollective.hare`). `Config/Hare.entitlements` carries the Sign in with Apple
capability.

Chat (S2) talks to the agent WebSocket directly (`docs/revamp/05-client-protocol.md`): `ChatSession` opens
`URLSessionChatSocket` with a fresh connect token on every connect and reconnect, and `MessageStreamReducer`
turns the streamed AI SDK chunks into `UIMessage` parts, as `ai`'s `processUIMessageStream` does. Parts the app
doesn't know render as raw JSON. `ProtocolFixtureTests` replays the frames recorded from real HareChat turns
in `apps/agents/test/fixtures/protocol`.

Home leads with `GET /api/v1/orgs/{orgId}/activity`. `AppModel` keeps what it loads tagged with its org, so
switching never shows another org's numbers, and `HomeView` rereads it every 10 seconds only while a run is live
and Home is on screen. Triggers and statuses this version doesn't know decode as `.unknown`.

Agent settings are laid out by the server (`settings-layout.ts`). `SettingsArrangement` then puts identity,
instructions and the model first and moves tuning into "Advanced" disclosure groups. It only moves elements, so
a field it doesn't know stays where the server put it and a save sends the whole definition.

### Large displays, iPhone Duo and folds

Layout follows the width SwiftUI proposes and the current size classes, never device checks, orientation or global
screen bounds. On iOS, `AppTabView` uses `TabView` with `.sidebarAdaptable` so compact iPhone keeps its Home, Agents
and Account tabs while iPad and a wide or unfolded Duo show a sidebar that also lists Members and Usage. Home and
Agents each own a `NavigationStack` that pushes the chat; the Mac uses `AppSplitView`.

`HareKit`'s `AdaptiveLayoutMetrics` / `makeLayoutMetrics(width:widthClass:isAccessibilitySize:)` holds the shared
layout math, with unit tests in `HareKit/Tests/HareKitTests/AdaptiveLayoutMetricsTests.swift`. Long lists, forms
and sign-in content (Home, Agents, Account, Members/Usage, Sign-in, agent settings and Memory) cap their readable
measure at 700pt and center on wide screens; `ConnectedAppsView` reflows its server rows into a two-column,
row-major grid once two readable columns and their gutter fit (280pt minimum per row, leaving room for list insets). Compact width and accessibility Dynamic Type sizes
always stay in one column, and controls remain reachable on compact iPhones. Safe areas around folds and camera
regions are left to the system containers and directional safe areas rather than measured and re-applied.

`HareUITests` keeps the compact-width flows and adds regular-width coverage in `AdaptiveLayoutUITests.swift`
(Home sections, org pages, Connected Apps actions and agent settings). Regular-width tests skip on compact
iPhones; the other UI test files skip on regular width.

Voice (S3) is `agents/voice` protocol v1 on a second socket to the same agent, with its own connect token.
The call button shows only when `getSettings` says the agent's voice is on. `VoiceSession` sends the
microphone as PCM16 mono 16 kHz (`AVAudioEngine` with voice processing for echo cancellation, and the
`voiceChat` audio session mode on iOS, resampled by `LinearResampler`), plays the agent's speech through
`AVAudioPlayerNode` in the format `audio_config` names (pcm16 directly; mp3, which HareChat sends today,
through `AVAudioFile`), and interrupts the agent when you talk over it. `VoiceFixtureTests` replays the
recorded call in `fixtures/protocol/voice.json`.

## Persona and activity orbs

An agent's colour is `persona.color` in its definition, picked from its id when unset (never graphite, which reads as grey). The persona
is the AI Elements `obsidian` animation through [rive-ios](https://github.com/rive-app/rive-ios) (MIT). The `.riv`
file has no published licence ([vercel/ai-elements#471](https://github.com/vercel/ai-elements/issues/471)), so
`PersonaAsset` fetches it from upstream at run time: never commit or bundle it. A dot in the agent's colour stands
in when it can't load. An idle persona holds still: a looping one kept the app busy enough to miss taps. Activity is [ThinkingOrbs](https://github.com/haplollc/ThinkingOrbs) (MIT), pinned by
revision. Only the `Hare` target links either; the Watch and TV apps show no persona.

## Apple Watch and Apple TV

`HareWatch/` (watchOS 11) and `HareTV/` (tvOS 18) hold only views; `HareCompanion/` has the sign-in and run-state
views both compile. Models, client, `ChatSession`, `AgentRunState` and `TranscriptEntry` come from `HareKit`. Agent
settings live in the `HareSettingsKit` package, which only `Hare` links: json-render does not build for watchOS.
Each app signs in by itself on hare-web's sign-in page: on the watch directly, on Apple TV through a nearby iPhone
or iPad.

- **HareWatch** lists agents with their status, shows an agent's run state and newest messages, and sends a prompt
  typed or dictated in the system keyboard. watchOS refuses WebSockets to ordinary apps on a real watch, although
  **the simulator allows them** (Apple TN3135), so `APIClient` gives it `HTTPChatSocket`: the same `ChatSession`,
  fed by polling `GET /agents/{agent}/{name}/get-messages` and sending through `POST …/runs` with `thread: "main"`.
  Replies arrive whole, a turn started on another device shows as "No Reply Yet" until its reply is stored, and
  stopping, retrying and approvals need another device.
- **HareTV** is a read-only monitor: a card per agent with its live state, and a transcript to read from the couch.

The iOS app contains HareWatch, so a TestFlight build installs both; the Mac app does not
(`scripts/check-watch-embedded.sh`, run in CI). HareTV has its layered icon and top shelf images, made from the iOS
icon by `scripts/make-tv-icon.py`. What is left is done in App Store Connect by the account owner:

- **Watch:** nothing to create, since it ships inside the iOS app. Add watch screenshots before App Store review. The
  first archive needs the App ID `com.biermancollective.hare.watchkitapp`, which cloud-managed signing registers if
  the API key has the Admin role.
- **TV:** add the tvOS platform to the Hare app record, then archive the `HareTV` scheme. The TestFlight workflow
  does not upload it yet.

## Calls as phone calls (CallKit)

On iPhone and iPad, a voice call is registered with CallKit (`HareKit/CallKitCall.swift`), so it shows as a call on
the lock screen, in the Dynamic Island, on headsets and in a car over Bluetooth or wired CarPlay's phone screen,
with mute and hang up from each. This needs no CarPlay entitlement, only the `voip` background mode. CallKit owns
the audio session: the engine starts when the system activates it. If the system won't take the call, the app runs
the audio itself as before. Calls are left out of the Phone app's Recents, there is no hold (answering a phone call
ends the Hare call), and there are no incoming calls or VoIP pushes.

CallKit is not used in China (`HandsFreeCall.allowsCallKit`, by device region or App Store storefront): App Review
rejects apps that show it there. Review may still object to a China listing that contains CallKit, so leaving China
mainland out of the app's availability is the sure way.

The car's call screen has no Interrupt button. With interrupt-on-speech off, the microphone is closed while the
agent speaks, so a reply can only be cut short on the phone.

## CarPlay (off by default)

`Hare/CarPlay/` is a voice-first CarPlay app: opening Hare in the car calls the agent spoken to last, and the list
behind it has the recent agents and then all of the selected organization's. A call shows CarPlay's voice control
template (connecting, listening, thinking, speaking, muted) with two buttons. The rules it follows, from Apple's
CarPlay Developer Guide (2026-10-13):

- The category is **voice-based conversational app**, entitlement
  `com.apple.developer.carplay-voice-based-conversation`, iOS 26.4 or later. One app holds one CarPlay category.
- Its templates are action sheet, alert, grid, list, tab bar, voice control, information and point of interest, at
  most three deep. There is no Now Playing template in this category; call status is the voice control template.
- Voice is the primary modality on launch. Replies are spoken: no transcript or imagery on the car's screen.
- The microphone is used only with the voice control template up, and the audio session is active only during a call.
- Nothing may tell the driver to pick up the phone, so the car says "Not signed in", never "Sign in on iPhone".

Automatic barge-in is off in the car (`HandsFreeCall.allowBargeIn`): the car plays the agent through its own speakers
and microphone, so the phone cannot cancel the echo and the agent would interrupt itself. The microphone is closed
while the agent speaks, and the **Interrupt** button cuts in.

Apple grants the entitlement per developer account on request, and claiming it without the grant breaks signing. The
`ENABLE_CARPLAY` build setting is therefore `0`, and default builds have no CarPlay code, scene or entitlement
(`scripts/check-carplay-off.sh`, run in CI). The account holder turns it on:

1. Request it at <https://developer.apple.com/contact/carplay/>: category "Voice-based conversational", the app
   and what it does in the car, and agree to the CarPlay Entitlement Addendum. Apple reviews the request and
   notifies the account.
2. In Certificates, IDs & Profiles, open the App ID `com.biermancollective.hare`, enable the CarPlay capability
   Apple assigned, and save. Make a provisioning profile for it (cloud-managed signing does once the capability is
   on the App ID).
3. Set `ENABLE_CARPLAY = 1` in the `Hare` target, both configurations, and update `scripts/check-carplay-off.sh`.
   The app then shows on every user's CarPlay home screen; it cannot be shown to some people only.

`ENABLE_CARPLAY=1` defines the Swift condition of the same name and switches to `Config/Info-CarPlay.plist` and
`Config/Hare-CarPlay.entitlements`, on iOS only. Keep those two in step with the default files. To compile it
unsigned for the simulator:

```sh
xcodebuild -project Hare.xcodeproj -scheme Hare -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=iOS Simulator' ENABLE_CARPLAY=1 build
```

## Siri and Shortcuts

`Hare/Intents/StartCallIntent.swift` is in every build and needs no entitlement: "Call Assistant in Hare" or "Talk
to Hare" starts a voice call, with the agent spoken to last when none is named. On iPhone and iPad it starts the
call through CallKit without opening the app, also from a locked device if
Account > Start Calls While Locked is on (off by default; otherwise iOS asks to unlock). It opens the app first if the
microphone isn't allowed yet or CallKit isn't used. CallKit is never used in China (device region or storefront).
It uses the car's screen instead when Hare is open in CarPlay. The logic both share (recent agents, call states, the reasons a call
can't start) is `HandsFreeCall` in `HareKit`, tested in `HandsFreeCallTests`.

## Build and test (headless, Xcode 16+)

```sh
cd apps/apple

# Unit tests
swift test --package-path HareKit
swift test --package-path HareSettingsKit

# iOS Simulator
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

# macOS
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build

# Apple Watch and Apple TV
xcodebuild -project Hare.xcodeproj -scheme HareWatch -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=watchOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project Hare.xcodeproj -scheme HareTV -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=tvOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

`HareUITests` launches the Debug build on sample data with `-HareStubData YES`; CI runs it on an iPhone
simulator, an iPad simulator and the Mac. A test for the other layout skips itself: `SplitViewUITests` covers
regular width on the iPad and the Mac, and `AdaptiveLayoutUITests` the iPad's wide pages.
Add `-HareStubMcpServers YES` for connected apps in each state, `-HareStubThread YES` for a sample thread,
`-HareStubDeleteAccountFails YES` to have account deletion refused, `-HareStubFirstReplyFails YES` to have the first
reply fail, or `-HareStubActivity sample` for a busy week on Home (`unsupported` acts as a server without the activity
endpoint; the default is an org with no runs).

Open `Hare.xcodeproj` in Xcode to run it. Signing is automatic with the Bierman Collective team (`666HGMV2LU`);
bundle id `com.biermancollective.hare`.

## TestFlight

Run the **Hare Apple TestFlight** workflow (`.github/workflows/hare-apple-testflight.yml`, Actions → Run
workflow, or `gh workflow run hare-apple-testflight.yml -f platform=both`). It calls the shared
`andrew-bierman/.github/.github/workflows/apple-testflight.yml`, archives iOS and macOS, and uploads with
cloud-managed signing using `ExportOptions-AppStore.plist`. The build number is the workflow's run number;
bump `MARKETING_VERSION` in the project for a new version. Repo secrets: `APP_STORE_CONNECT_API_KEY_ID`,
`APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_API_KEY_BASE64` (base64 of the App Store Connect API
`.p8`, Admin or App Manager role).

The app icon comes from `scripts/make-icon.swift` (white `hare.fill` on orange); rerun it on a Mac and resize
the macOS sizes with `sips` to change it. `Hare/PrivacyInfo.xcprivacy` declares user content and user id
(app functionality, not tracking) and the `UserDefaults` reason; `Config/Info.plist` sets
`ITSAppUsesNonExemptEncryption = NO`.
