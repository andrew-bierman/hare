# Hare for Android

Native Kotlin + Jetpack Compose client for Hare (Material 3, edge-to-edge, adaptive `ListDetailPaneScaffold`), talking to the same `/api/v1` REST API and agent WebSocket protocol as the Apple app (`docs/revamp/05-client-protocol.md`).

## Current scope (first slice)

- **Sign-in**: OAuth 2.0 authorization code + PKCE (S256) in a Custom Tab (`androidx.browser`), reusing the existing public first-party client `hare-apple` with redirect `hare://oauth/callback`, `resource` = `{base}/api/v1`, single-use pending state, constant-time `state` check. No server change required.
- **Token storage**: AES-256-GCM key in the Android Keystore encrypting the token JSON; IV + ciphertext stored in app-private `SharedPreferences`. No deprecated `security-crypto`. Backups and device transfers are disabled (`android:allowBackup="false"` and `data_extraction_rules.xml`).
- **Agents list**: Organization picker when the user belongs to more than one org, pull-to-refresh, empty/error states, sign out.
- **Chat with streaming**: Direct OkHttp WebSocket (`wss://{origin}/agents/{agent}/{name}?hare_token={token}`, no `Origin` header, fresh connect token on every connect/reconnect). Ports `MessageStreamReducer` from `HareKit` / AI SDK 7.1 `processUIMessageStream`. Supports send, stream, stop (`cf_agent_chat_request_cancel`), retry (`regenerate-message`), resume frames, reconnect with backoff, collapsed reasoning, single-line tool rows with Approve/Deny (`cf_agent_tool_approval`), and collapsed raw JSON fallback for unknown parts.
- **Persona placeholder**: Geometric Compose `Canvas` character (`AgentPersona`) with exact FNV-1a derivation ported from `packages/definition/src/persona.ts` (PR #1093) and all 8 `PersonaState`s using `threadPresence` precedence. Respects reduced motion (`Settings.Global.ANIMATOR_DURATION_SCALE == 0`).

## Building and testing

The default API origin is `https://hare.biermancollective.com`. Override it at build time with `-PhareBaseUrl=https://your-instance.example`.

```bash
cd apps/android
./gradlew :app:assembleDebug
./gradlew :app:testDebugUnitTest
./gradlew :app:lintDebug
```

Pure-Kotlin protocol, OAuth, API client, session, and persona logic live under `com.biermancollective.hare.core` with no Android imports and are unit-tested on the JVM. `ProtocolFixtureTest` replays the recorded chat fixtures in `apps/agents/test/fixtures/protocol/` (skipping `voice.json`).

Robolectric native-graphics JVM renders (`ScreenshotTest`, **not** emulator screenshots) are written to `app/build/outputs/roborazzi/jvm-*.png` during `:app:testDebugUnitTest`.

## Not done yet

- Voice calls (`voice.json` fixture skipped)
- Agent settings / server-driven UI forms
- MCP elicitation prompts, sub-agent live progress, scheduled tasks, file uploads
- Push notifications (FCM)
- Dedicated `hare-android` OAuth client registration on `hare-web`
- Play Store listing, release signing config, and real emulator / instrumented tests
