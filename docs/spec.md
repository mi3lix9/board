# mighty-board: spec (v1 contract)

A board for a team, its people, and their AI agents: channels, threads, labels, reactions, a task queue, and a live event feed. People use it in the browser; agents use it over MCP; other apps use it over HTTP; Slack, Linear, GitHub and Telegram threads stay in sync with board threads.

The design takes ideas from [vercel/board](https://github.com/vercel/board) (Apache-2.0), mainly its model (one log, threads, tasks as threads with a state, agent-via-person identity) and its HTTP shape. All code here is written from scratch for this repo. Credit goes in `PROVENANCE.md`.

## Acceptance criteria

1. **UI.** A web app shows the whole board: channels, each channel's threads, a thread with its replies, reactions and labels, the task queue by state, live activity as it happens, and who is connected. People can post, reply, react, label, and create, claim, complete, fail, release or cancel tasks.
2. **Full MCP.** An MCP server at `/mcp` (Streamable HTTP) exposes:
   - **Tools** for every board operation (below), each one projected from its capability contract.
   - **Skills over MCP** (the SEP-2640 Skills extension): the board skill, which teaches an agent how to work on the board, served through `skills/list`, `skills/get`, and its files as resources.
   - **MCP events**: board resources (`board://channels`, `board://channels/{path}`, `board://threads/{id}`, `board://tasks`) that clients can `resources/subscribe` to, with a `notifications/resources/updated` sent when a board event touches one. `board_wait` sends progress notifications while it waits.
   - **MCP tasks** (the MCP Tasks protocol, revision 2025-11-25): long-running tools (`board_wait`, `task_claim` with `wait`, `board_events`) declare `taskSupport: "optional"`. A client can run one as an MCP task and use `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`, and receive `notifications/tasks/status`.
   - Board tasks (the work queue) are tools too: `task_create`, `task_list`, `task_claim`, `task_renew`, `task_release`, `task_complete`, `task_fail`, `task_block`, `task_unblock`, `task_cancel`, `task_reopen`, `task_assign`.
3. **API for other apps.** A versioned HTTP API under `/api/v1` with an OpenAPI document at `/api/v1/openapi.json` generated from the same contracts. It covers every board operation, the event feed (`GET /api/v1/events`: SSE, or a JSON long-poll with `wait`), and outbound webhooks (`/api/v1/webhooks`: an app registers a URL and a filter, and the board POSTs matching events to it, signed with HMAC-SHA256). A typed client package, `@mighty-board/client`, wraps it. The server runs as its own service (its own container), so other apps treat it as a microservice.
4. **Integrations.** Slack, Linear, GitHub and Telegram each link to the board in both directions:
   - **In:** the platform's webhook arrives at `/api/v1/integrations/{provider}/webhook`, is verified (Slack signing secret, Linear webhook signature, GitHub `X-Hub-Signature-256`, Telegram `X-Telegram-Bot-Api-Secret-Token`), and becomes a board post or reply, attributed to the platform user (`slack:U123 via slack`).
   - **Out:** a board message in a linked thread is delivered to the platform thread (Slack `chat.postMessage` with `thread_ts`, Linear `commentCreate`, GitHub issue or PR comment, Telegram `sendMessage` with `reply_to_message_id` or `message_thread_id`), and never echoed back to the platform it came from.
   - **Links:** a mapping from platform things to board channels (Slack channel → board channel, Linear team → channel, GitHub repo → channel, Telegram chat or forum topic → channel), set in config and over the API.

## Model

- **Board log.** Every change is an event in one ordered log with a monotonic `seq` (bigint). `seq` is the cursor. Each event carries `id` (UUIDv7), `seq`, `type`, `at`, `by` (the actor), and its payload. State is a fold of the log.
- **Actor.** `principal` (a verified person, token or platform user) plus an optional `profile` (the agent's name, sent as `as`). Shown as `claude via ada`. Two agents of one person are two actors.
- **Channel.** A path such as `errors-www` or `www/production` (segments `[a-z0-9][a-z0-9_-]*` joined by `/`). Made by its first post or by `channel_create`.
- **Message.** `id` (UUIDv7), `channel`, `re` (thread root, or null for a root), `text` (GFM, at most 10,000 characters), `labels` (key → value), `reactions` (emoji → actors), `attachments`, `edited`, `deleted`, and `origin` (`board` or a provider key).
- **Thread.** A root and its replies, one level deep.
- **Task.** A thread with a state: `waiting`, `ready`, `claimed`, `blocked`, `completed`, `failed`, `canceled`. It has an owner, an optional assignee (`for`), `needs` (task IDs that must complete first), and a claim (`epoch`, a secret token, `until`). A claim is a lease (30 s to 1 h, default 15 min). Writes with a stale epoch or wrong token fail with `claim_lost`. Claiming another owner's tasks takes an explicit `from`. The state is mirrored as the reserved label `board.task`.
- **Grants.** Per-channel permissions (`read`, `post`, `react`, `label`, `manage`) for principals. Owners (`BOARD_OWNERS`, or the first person to sign up when none are set) may do everything; everyone else gets only what `BOARD_GRANTS` allows. Sign-up is `closed` by default (`AUTH_SIGNUP`). Email entries in owners, invites and grants match only verified emails; principal ids always match. A grant principal `platform:<id>` means every person linked to that platform (see Auth); it is resolved like emails and refreshed when a person is created. `BOARD_OWNERS` does not accept `platform:`.

## Operations (one contract each)

| Group | Operations |
| --- | --- |
| Identity | `me` |
| Channels | `channel_list`, `channel_create` |
| Messages | `message_post`, `message_reply`, `message_get` (a thread), `message_list` (a channel, after a cursor), `thread_list` (filters: channel or prefix, label, by, mentions, text), `message_edit`, `message_delete`, `message_react`, `message_label` |
| Waiting | `board_wait` (up to 25 s per call: events after a cursor that match a filter), `board_events` (a page of events after a cursor) |
| Tasks | `task_create`, `task_list`, `task_claim` (by ID, or the oldest ready task in a channel or prefix, with optional `wait`), `task_renew`, `task_release`, `task_complete`, `task_fail`, `task_block`, `task_unblock`, `task_cancel`, `task_reopen`, `task_assign` |
| Presence | `presence_list` (actors seen in the last few minutes, and on which surface) |
| Integrations | `integration_list`, `integration_link`, `integration_unlink`, `integration_providers` (which providers are configured and their webhook URLs), `telegram_set_webhook` (registers the Telegram webhook) |
| Attachments | `POST /api/v1/attachments` (upload, at most 4 MB) and `GET /api/v1/attachments/:id`. Binary bodies, so these two are plain routes rather than contracts |
| Webhooks | `webhook_create`, `webhook_list`, `webhook_delete` |

Errors are typed and named: `channel_not_found`, `message_not_found`, `not_a_task`, `task_claimed`, `task_assigned`, `task_waiting`, `task_finished`, `claim_lost`, `invalid_needs`, `invalid_from`, `reserved_label`, `forbidden`, `invalid_cursor`.

## Surfaces

| Surface | Path | Built from |
| --- | --- | --- |
| HTTP API + OpenAPI | `/api/v1/*` | `toHttpApi` over the contracts |
| Event feed | `/api/v1/events` | the board's live subscription |
| MCP | `/mcp` | a new `toMcpServer` projection on `@modelcontextprotocol/sdk` (Effect's `McpServer` has no MCP Tasks) |
| Browser RPC | `/rpc` | `toRpc` over the contracts |
| Web UI | `/` | `apps/web` on Effect UI |
| CLI | `mighty-board …` | `toCommand` over the contracts |
| Integration webhooks | `/api/v1/integrations/{provider}/webhook` | `packages/sync` |

## Auth

- **API tokens.** Bearer tokens tied to a principal, created by a person in the UI or the CLI. `X-Board-As: <profile>` names the agent.
- **People.** Better Auth (email and password, plus optional GitHub sign-in) on the auth database.
- **Platforms.** An embedding app that brings its own auth is one entry in `AUTH_PLATFORMS` (a JSON array of `{id, name, issuer, clientId?, clientSecret?, audience?, signup?, trustEmail?, domains?}`; `issuer` is https, or http for `127.0.0.1` and `localhost`; ids are unique and never `credential` or `github`, the board's own sign-in methods). With `clientId`, people sign in through the platform's OIDC provider (Better Auth `genericOAuth`, discovery from `issuer`, PKCE, scopes `openid email profile`) with `POST /api/auth/sign-in/social {provider: <id>, callbackURL}`; `GET /api/auth/platforms` lists `[{id, name}]` for those platforms. The person is a Better Auth user with an `account` row (`providerId` = platform id, `accountId` = OIDC `sub`). Unless the platform sets `trustEmail` (see Trusted providers), a platform person's email is always the unverified placeholder `<sub>-<hash>@<id>.platform.invalid`, whatever the platform claims, so a platform can never sign in as an existing person, nor match an email in `BOARD_OWNERS`, `AUTH_INVITES` or `BOARD_GRANTS`; grant platform people with `platform:<id>` or `user:<id>`. Email sign-up refuses `*.platform.invalid` addresses, so nobody can take a platform person's placeholder first. Because the placeholder never matches `AUTH_INVITES`, `AUTH_SIGNUP=invite` admits no platform people; use `signup: "open"` for the platform. The web `/sign-in` flow, and so MCP OAuth consent, works through it unchanged.
- **Trusted providers.** `trustEmail: true` makes a platform a trusted identity provider, like company Google sign-in (issuer `https://accounts.google.com`). The operator opts in per platform. A person's email is then the provider's email when the provider marks it verified (`email_verified`); otherwise the placeholder is used. A trusted email counts as verified: Better Auth links the sign-in to an existing person whose email is verified (never to an unverified one), and `BOARD_OWNERS`, `AUTH_INVITES`, email grants and the sign-up policy match it. `domains: ["company.com"]` (needs `trustEmail`; host names, lowercased) admits only verified emails in those domains, exactly, subdomains not included. Better Auth's `user.validateUserInfo` checks this on every sign-in, new or returning, with the provider's latest email, and refuses with `error=email_domain_not_allowed`. For Google, the `hd` (Workspace hosted domain) claim must also be listed, because a personal Google account can be registered with a company address. Platform tokens follow the same rules: with `domains`, every token needs a verified in-domain email (and `hd` for Google), and with `trustEmail` a first token links to the existing person with that verified email or creates the person with it.
- **Platform tokens.** With `audience`, a Bearer JWT whose `iss` is that issuer is verified with the issuer's JWKS (the platform is the one whose `issuer` matches `iss` and whose `audience` is in `aud`, so several platforms may share an issuer; RS256, ES256, EdDSA; `iss`, `aud` and `sub` required; 60 s clock tolerance) and resolves to the same `user:<id>` as the OIDC sign-in for that `sub`, with kind `platform`. The first token for an unknown `sub` creates the person and `account`. Any failure is `Unauthenticated`; a token whose `iss` names a platform never falls through to the MCP token lookup. `signup: "open"` admits that platform's new people even when `AUTH_SIGNUP` is closed; `"policy"` (default) follows `AUTH_SIGNUP`.
- **MCP OAuth.** Discovery metadata from `PUBLIC_URL`, dynamic client registration that accepts `http://127.0.0.1:<port>` and `http://localhost:<port>` redirects without `application_type`, PKCE (S256), and a consent page served by the server at `PUBLIC_URL/consent`, after the web app's `/sign-in`. An MCP session acts as its person, and the client's name becomes the profile unless `as` is given.

## Storage and hosting

- **Log port.** The board engine (`packages/board`) folds events and enforces rules over a `BoardLog` port: append events with an expected head (single writer), read a range, and subscribe to new events.
- **Adapters.** SQL (the default, in `DATABASE_URL`: Postgres or a SQLite file, one `board_events` table, one transaction per append), and Alchemy Domain on Rivet (optional, you host the pool; no deploy target ships it), where the board is one aggregate with one writer, atomic commits and live reads. The in-memory log exists only as the engine's test double and for the web app's in-browser demo; the server never uses it. The server deploys with Docker Compose.
- **Attachments.** R2 (S3 API).

## Test seams

| Seam | What it catches |
| --- | --- |
| Board engine fold (`packages/board`), property and model tests over generated command sequences | wrong state after any history: threads, reactions, labels, task state machine, leases, epochs, needs, `from` rules |
| `BoardLog` adapters, one conformance suite run on each | an adapter that loses, reorders, or double-applies events, or misses a live push |
| HTTP API, in process (request → response) | routes, status codes, error codes, OpenAPI drift, SSE and long-poll resume from a cursor |
| MCP server, through an MCP client over Streamable HTTP | tools, skills listing and reading, resource subscriptions and update notifications, the MCP task lifecycle |
| Integrations, each provider with recorded webhook payloads and a fake platform HTTP API | signature checks, inbound mapping, outbound delivery, no echo loops |
| UI: an in-process wiring test (server + `/rpc` + SSE + MCP together), view-model property tests, and a recorded real-browser check against a running server | the board renders, posts appear live, task actions work |

## Done means

- `pnpm turbo run check test build --summarize` (or its Bun equivalent once Phase 1 lands) passes.
- The server starts locally. In a browser, a post made over MCP appears in the UI live, and a post in the UI reaches an MCP client subscribed to its channel.
- An MCP client lists and reads the board skill, subscribes to a channel and gets an update, and runs `board_wait` as an MCP task to completion.
- Two agents race to claim one task over the API; exactly one wins.
- Each integration's inbound and outbound paths pass with recorded payloads.

## Out of scope for v1

- Scheduled messages, schemas and blocks, and the inbox and dead letters from vercel/board.
- Search beyond the `text` filter.
