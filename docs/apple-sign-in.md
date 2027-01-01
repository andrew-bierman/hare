# Sign in with Apple setup

Apple Developer account setup and the matching `hare-web` Worker configuration. Never commit the `.p8`
key or any generated secret.

## Apple Developer account

1. **App ID** — Identifiers → App IDs: use `com.biermancollective.hare` and enable the **Sign in with
   Apple** capability. This is the native app's bundle id (`APPLE_APP_BUNDLE_IDENTIFIER`).
2. **Services ID** — Identifiers → Services IDs: create a Services ID for web OAuth (for example
   `com.biermancollective.hare.web`), enable Sign in with Apple with `com.biermancollective.hare` as the
   Primary App ID, and add these Return URLs:
   - `https://hare.biermancollective.com/api/auth/callback/apple`
   - optional local dev: `http://localhost:5173/api/auth/callback/apple` (must match the local `BETTER_AUTH_URL`)
3. **Key** — Keys → create a Sign in with Apple key, download the `.p8` file once, and record its **Key
   ID** and your **Team ID**.

## `hare-web` Worker configuration

| Name | Purpose |
| --- | --- |
| `APPLE_CLIENT_ID` | The Services ID for web OAuth |
| `APPLE_CLIENT_SECRET` | Client secret generated from the `.p8` key (alternative to the three inputs below) |
| `APPLE_TEAM_ID` | Apple Developer Team ID (secret-generation input) |
| `APPLE_KEY_ID` | Key ID of the Sign in with Apple `.p8` key (secret-generation input) |
| `APPLE_PRIVATE_KEY` | Contents of the `.p8` private key (secret-generation input) |
| `APPLE_APP_BUNDLE_IDENTIFIER` | `com.biermancollective.hare`, the audience for native id-token sign-in |

Set the secret values with `wrangler secret put` from `apps/web`:

```sh
cd apps/web

# Either provide the client secret directly:
bunx wrangler secret put APPLE_CLIENT_SECRET

# Or provide the generation inputs instead (the Worker signs the client secret from the .p8 key):
bunx wrangler secret put APPLE_KEY_ID
bunx wrangler secret put APPLE_PRIVATE_KEY < /path/to/AuthKey_<KEY_ID>.p8
```

`APPLE_CLIENT_ID`, `APPLE_TEAM_ID` and `APPLE_APP_BUNDLE_IDENTIFIER` are identifiers, not secrets: list them as Worker
`vars` in `apps/web/wrangler.jsonc` (with `.dev.vars` overrides for local dev). Use either
`APPLE_CLIENT_SECRET` or `APPLE_TEAM_ID` + `APPLE_KEY_ID` + `APPLE_PRIVATE_KEY`.

**Native only.** With just `APPLE_APP_BUNDLE_IDENTIFIER` set (the default in `wrangler.jsonc`), the
native app can sign in with Apple, because its identity token needs no client secret. The web sign-in
page offers Apple only when the client ID and secret are set too.

**Account deletion.** Apple asks apps to revoke the user's tokens when an account is deleted. That needs
`APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` even when sign-in is native only: a static `APPLE_CLIENT_SECRET`
works for the Services ID alone. The app sends Apple's authorization code with each sign-in, `hare-web`
trades it for a refresh token (`apple_app_tokens`), and deleting the account revokes that and the website's
token. Revoking comes last and never stops a deletion. When Apple does not confirm it, or there is no token
(no key yet, or the last app sign-in was before the key was set), the person is told how to remove Hare from
their Apple Account.

**Optional provider.** Remove `APPLE_APP_BUNDLE_IDENTIFIER` as well to keep sign-in GitHub-only.
