# hare-web auth setup (F3)

Better Auth 1.6 runs in hare-web at `/api/auth/*` with GitHub sign-in and the `organization`, `admin` and
`jwt` plugins. The JWKS is served at `/api/auth/jwks`. Code: `apps/hare-web/src/lib/auth.ts`.

## GitHub OAuth app (create by hand; not done by any agent)

- Homepage URL: `https://hare.biermancollective.com`
- Callback URL: `https://hare.biermancollective.com/api/auth/callback/github`
- For local dev, a second app with `http://localhost:5173/api/auth/callback/github`.

## Variables

| Name | Kind | Value |
|---|---|---|
| `BETTER_AUTH_SECRET` | secret | 32+ random bytes (`openssl rand -hex 32`) |
| `GITHUB_CLIENT_ID` | var (`wrangler.jsonc`) | `Ov23liI0fQGoxTDwT68B`, the "Hare" OAuth app in the Bierman-Collective org (public; `.dev.vars` overrides it locally) |
| `GITHUB_CLIENT_SECRET` | secret | from the OAuth app |
| `BETTER_AUTH_URL` | var (`wrangler.jsonc`) | `https://hare.biermancollective.com` |
| `HARE_ALLOWED_GITHUB_IDS` | var | comma-separated numeric GitHub user ids that may sign in; `94939237` (andrew-bierman) |
| `HARE_LAUNCHED` | var (`wrangler.jsonc`) | `"false"` (default) keeps sign-up closed and hides pricing; `"true"` opens GitHub sign-up to any account and shows the pricing section on `/` |
| `HARE_ADMIN_USER_IDS` | secret | comma-separated Better Auth user ids of platform admins; a secret (not in `wrangler.jsonc`) so admin can't be granted through a PR, and deploys don't reset it |

Set secrets with `wrangler secret put <NAME>` in `apps/hare-web`; for local dev put them in
`apps/hare-web/.dev.vars` (gitignored) along with `BETTER_AUTH_URL=http://localhost:5173`.

## Rules the config enforces

- **Sign-up is closed** while `HARE_LAUNCHED` is `"false"` (default). A GitHub account whose id is not in
  `HARE_ALLOWED_GITHUB_IDS` (and without an existing account row or valid pending invite) is refused before
  any user or session row is written. When `HARE_LAUNCHED` is `"true"`, any GitHub account may sign in.
  Email and password are off.
- **Personal org.** Creating a user creates an org the user owns; every org gets its `org_billing` row when it is
  created. A new session starts in the user's oldest org.
- **No hard delete with money history.** Deleting an org that has `ledger_entries` is refused; suspend it through
  `org_billing.status` instead (the ledger FK has no cascade either).
- **Platform admin bootstrap.** After R1, Andrew signs in with GitHub once, reads his user id from the `user`
  table, and sets it as the `HARE_ADMIN_USER_IDS` secret on hare-web (dashboard or `wrangler secret put`).

Server functions use the middlewares in `apps/hare-web/src/lib/auth-guards.ts`: `authMiddleware` (signed in),
`memberMiddleware` (member of the active org), `orgAdminMiddleware` (owner or admin) and
`platformAdminMiddleware`.
