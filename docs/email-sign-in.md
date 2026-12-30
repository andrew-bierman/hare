# Email: sign-in links, invites and the test mailbox

Hare sends two kinds of email, both through Cloudflare Email Sending (the `EMAIL` binding in
`apps/web/wrangler.jsonc`, from `HARE_EMAIL_FROM`):

- **Sign-in links.** "Continue with email" on `/sign-in` and on an invite page sends a link that signs
  the person in. Code: `apps/web/src/lib/email-sign-in.ts` (Better Auth's magic link plugin).
- **Invitations.** Members > Invite by email creates an invitation for that address and emails its
  link (`inviteByEmail` in `packages/core/src/members.ts`). "Create invite link" still makes a link to
  copy and share by hand; that one sends no mail.

## Who gets a sign-in link

A link is sent only when the address already has an account, or has a pending invitation that has not
expired, or sign-up is open (`HARE_LAUNCHED=true`, or self-hosted). Any other address gets the same
"check your email" answer and no mail, so the form does not reveal who has an account. Email sign-in
never opens sign-up by itself.

A link works once, for 10 minutes (`HARE_EMAIL_LINK_TTL_SECONDS`, between 60 and 3600). The database
stores only a hash of its token.

## Limits

- Requests to `/api/auth/*` share the per-IP `RL_AUTH` limit.
- `RL_EMAIL_SEND` allows 3 requests a minute for one address, and separately 3 messages a minute to one
  address (sign-in links and invites together).

## Turning it off

| Control | Where | Effect |
| --- | --- | --- |
| Admin switch | Admin > Email sign-in (stored in `PLATFORM_KV`) | Stops new links at once; the button disappears from the sign-in page. On by default. |
| `HARE_EMAIL_SIGN_IN="false"` | `wrangler.jsonc` vars | Disables it for the deployment. |
| No `EMAIL` binding or no `HARE_EMAIL_FROM` | `wrangler.jsonc` | No mail at all: no sign-in links, and Invite by email says so. |

The Admin card shows what is in effect, not only the switch.

## Cloudflare setup (production)

- `hare.biermancollective.com` is onboarded to Email Sending. Its records sit under
  `cf-bounce.hare.biermancollective.com` and `_dmarc.hare.biermancollective.com`.
- `hare.biermancollective.com` is also an Email Routing subdomain, so it can receive mail. The apex
  `biermancollective.com` receives mail elsewhere and its `MX` records must not be changed.
- KV namespace `hare-platform` is bound as `PLATFORM_KV`.

## The test mailbox

Addresses in `HARE_TEST_INBOX_ADDRESSES` (production: `e2e@hare.biermancollective.com`) are delivered
by an Email Routing rule to `hare-web`'s `email` handler (`apps/web/src/lib/test-inbox.ts`). It keeps
the latest message to each address in `PLATFORM_KV` under `inbox:<address>` for one hour, as JSON:
`to`, `from`, `subject`, `text`, `html`, `links`, `receivedAt`. Mail to any other address is rejected.
No route in the app serves these messages; read them through the Cloudflare API.

### Signing in as the test user

The test user is an ordinary member, invited by email like anyone else. Once
`e2e@hare.biermancollective.com` has been invited (Members > Invite by email) or has an account:

1. Ask for a link:

   ```sh
   curl -sS -X POST https://hare.biermancollective.com/api/auth/sign-in/magic-link \
     -H 'content-type: application/json' -H 'origin: https://hare.biermancollective.com' \
     -d '{"email":"e2e@hare.biermancollective.com","callbackURL":"/"}'
   ```

   Or use the page: `/sign-in` > Continue with email.
2. Read the message, allowing a few seconds for delivery. With the Cloudflare API (account
   `a0adf59e1ef3edc3d2bbc2ff272474bc`, namespace `d234398c021c4289bfcc1d9e4077b210`):

   ```
   GET /accounts/{account_id}/storage/kv/namespaces/{namespace_id}/values/inbox%3Ae2e%40hare.biermancollective.com
   ```

   Check `receivedAt` is newer than step 1, then take the entry of `links` that contains
   `/api/auth/magic-link/verify`.
3. Open that link in the browser session that should be signed in. It sets the session cookie and
   lands on `/`. The link works once.
4. The first time only, accept the invitation: open the `/invite/<id>` link from the invitation email
   (the same KV key, read before step 1 overwrites it, or ask for it to be sent again) and choose
   **Accept invite**.
