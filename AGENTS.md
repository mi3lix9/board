# Agent instructions

For a non-trivial task, start with `skills/rat-stack-mode`.

This file is the repo law for agents and contributors. It holds commands, validation rules, architecture constraints, and project stop rules. Read `VISION.md` for intent before planning substantial work. `VISION.md` does not override this file. Pi sessions also load `.pi/APPEND_SYSTEM.md` and the repo-local extension `.pi/extensions/project.ts`.

## Project decisions (agent board)

This repo is becoming a self-hosted agent board, built as a clone of rat-stack with targeted changes. These decisions override the rat-stack text below wherever the two conflict. The foundation slice has landed: the workspace is cut down, renamed to `@mighty-board/*`, and moved to Bun. Later slices add the board, Docker, Rivet, MCP and UI pieces named above.

- Approach: keep rat-stack's code, structure and choices, including Alchemy. Change only what self-hosting with Docker and Bun forces. Do not redesign pieces that already work.
- Runtime: Bun is the engine, package manager, script runner and test runner. It replaces Node and pnpm.
- Framework: Effect 4 with rat-stack's `capability` contracts and projections, on `@effect/platform-bun`.
- Infrastructure: Alchemy stays (`apps/infra`), using `@alchemy.run/docker` and `@alchemy.run/rivet` for the app. The app uses no Cloudflare Workers, Cloudflare Durable Objects or D1. Cloudflare stays only for R2 and the Turbo remote cache.
- Durable state: Alchemy Domain models stay the rule, hosted on Rivet (`@alchemy.run/domain/Rivet`). Rivet is the open-source, self-hosted equivalent of Durable Objects: each aggregate instance is a `Rivet.DurableObject` with its own SQLite, running on a Docker node pool behind Rivet's control plane.
- Database: `DATABASE_URL` is the one database: `postgres://…` is Postgres 17, `sqlite:<path>` or unset is a SQLite file (default `sqlite:data/board.db`). The server's board log (`BOARD_LOG=sql`, the default) and Better Auth both live there; nothing the server owns is kept in process memory. The `BOARD_LOG=rivet` deployment keeps aggregate events in each Rivet instance's SQLite and uses Postgres for Better Auth. The event stream has one ordered sequence that backs cursors; every generated ID is a UUIDv7.
- Realtime: Durable Object style. Each channel is one Rivet instance and the only writer for that channel. Domain live reads over `Domain.protocolWebSocket` push every commit down the WebSocket to its subscribers. Waiters re-check every ~30 s in case a push is missed. No LISTEN/NOTIFY or Redis.
- Attachments: R2.
- Build cache: keep Turborepo with the `alchemy-turbo-cache` R2 remote cache (`packages/turbo-cache`).
- Lint and format: Oxlint and Oxfmt, run through `bunx`, keeping rat-stack's custom rules.
- Tests: the existing `@effect/vitest` suites run on the Bun runtime with `bunx --bun vitest`.
- UI: Effect UI (`@effect/ui` and `@effect/ui-kit`) replaces Foldkit.
- Auth: keep Better Auth, adding the MCP OAuth provider, loopback callbacks and a consent page.
- MCP: `/mcp` is a new `toMcpServer` projection in `packages/capability`, built on `@modelcontextprotocol/sdk`, because Effect's `McpServer` has no MCP Tasks. It serves tools from the contracts, the board skill (SEP-2640), resource subscriptions for board events, and MCP Tasks for long-running tools. `toToolkit` stays for the local stdio CLI.
- Board engine: `packages/board` folds one ordered event log over a `BoardLog` port. The durable adapter is an Alchemy Domain aggregate, so the engine's rules stay host-agnostic and Domain owns atomic commits and live reads.
- Integrations: Slack, Linear, GitHub and Telegram, two-way, in `packages/sync`.
- Inspiration: the model follows vercel/board (Apache-2.0). Code is written from scratch; credit lives in `PROVENANCE.md`.
- Transport: `board_wait` long-polls for up to 25 s; the UI and API clients use Server-Sent Events that resume from the event cursor.
- Deployment: `alchemy deploy` to a Docker engine in Swarm mode (one node is enough): Rivet's control plane and node pool, Postgres, and the gateway. No Kubernetes chart.
- License: MIT. Keep rat-stack's MIT notice for code carried over from it.
- Name: workspace packages are `@mighty-board/*` and stay private.

## Stack contract

Workspace `package.json` files declare the pinned stack. [README.md](./README.md) summarizes it. Keep dependencies exact. Repo-local config wins. Record drift instead of silently migrating the project.

- Bun `1.4.4` workspaces (`apps/*`, `packages/*`) with `bun.lock` and Turborepo. `bunfig.toml` selects the hoisted linker so declaration output of Git dependencies stays portable. `trustedDependencies`, `overrides` and `workspaces` live in the root `package.json`.
- Effect `4.1.4` and `@effect/platform-bun` `4.1.4`. Every Effect package resolves to one runtime. Crypto lives in `effect/crypto/*`: `SecureRandom` and `Digest` replace the removed `effect/Crypto`.
- XState `6.0.0-beta.3` for finite lifecycles, retries, cancellation, and resumability
- `@xstate/effect` `1.0.0-beta.2` bridges the two: machines run as scoped Effects via `createEffectActor`, side effects are declared `createEffectLogic` actors. `vendor/README.md` keeps the rules for the next unpublished pin
- Alchemy `2.0.0-beta.87` with the `@alchemy.run/cloudflare`, `@alchemy.run/drizzle`, `@alchemy.run/sql` and `@alchemy.run/domain` providers (Infrastructure as Effects) for every cloud resource; declared in `apps/infra/alchemy.run.ts`, authenticated through Alchemy profiles, never through env vars in this repo. `@alchemy.run/test` `2.0.0-beta.87` runs the Worker runtime tests
- TypeScript `7.0.2` in strict mode, patched by `@effect/tsgo` `0.69.0` in `prepare` so the Effect language service diagnostics in `tsconfig.base.json` fail `tsc`, not just the editor. Escape hatch for a real boundary: `// @effect-diagnostics-next-line <rule>:off` with a reason
- `@yielded/effect-tsrs` `0.2.3` runs `typecheck` and `check` with `diagnostics --project tsconfig.json --strict --type-check`. `--type-check` includes ordinary TypeScript diagnostics; `--strict` makes Effect warnings fail. Keep `ignoreEffectWarningsInTscExitCode` false. Patched TypeScript `7.0.2` with `@effect/tsgo` `0.69.0` runs through `typecheck:tsc` and `typecheck:parity` at checker bumps, not on every CI run. Report any checker disagreement.
- Plain tsrs `0.25.0-ts7.1.0-beta` stays in `typecheck:fast`, targeting TypeScript `7.1.0-beta`. It has no Effect diagnostics; use `typecheck` or `check` for those.
- `@effect/vitest` `4.1.4` for every Effect test: `it.effect` and `it.layer(layer)`; `Effect.run*` and `ManagedRuntime.make` in test files are a lint error. Vitest `5.1.0` runs on Bun with `bunx --bun vitest`.
- `@oxlint/plugins` `1.93.0` for the typed lint rules in `scripts/oxlint-plugin-*.ts` and the vendored [anti-slop](https://github.com/dmmulroy/anti-slop) rules in `tools/oxlint/anti-slop/` (all generic rules plus the Effect group, at `error`). The copy is ours; `UPSTREAM.md` there says where it came from and how to take upstream fixes
- The MIT rules from Landmines live in `tools/oxlint/landmines/`, with no npm dependency. Retries and unsignaled polls warn, like fixed sleeps and explicit timeouts. Loosening any other fence rule needs owner sign-off. For budgeted warnings, `bun run check:landmines` enforces exact, reasoned entries and requires stale entries to be removed.
- Oxlint `1.93.0` with Ultracite `8.2.0`, Oxfmt `0.78.0`, and Turborepo `2.11.11`, run through `bunx`
- varlock `1.25.0`: declare every env var in `.env.schema`, never read `.env.local` directly, run `bun run env:check` after schema edits

### Recorded drift from the Bun move

- `scripts/turbo-inputs.ts` and `scripts/turbo-inputs.test.ts` run on Node (`node --test`, `node scripts/turbo-inputs.ts`). TypeScript's sync API reads `stdout._handle.fd` from its child process, which Bun does not provide.
- `packages/core/test/anti-slop-fork-rules.test.ts` and `packages/core/test/landmines.test.ts` run on Node through `bunx vitest run` (no `--bun`). The `valid` cases of oxlint's `RuleTester` fail under Bun's runtime and pass under Node `24.18.0`. The rest of core runs on Bun.
- `node --test skills/security-audit/*.test.cjs` stays on Node: those are CommonJS `node:test` files.
- Hook scripts under `scripts/hooks/` keep a Node shebang; they are tool-side and run before any Bun install.
- `alchemy-turbo-cache` is a Git dependency whose own `prepare` expects pnpm and its dev dependencies. Bun installs neither, so the root `postinstall` builds it with `tsc -p node_modules/alchemy-turbo-cache/tsconfig.build.json`. It is not in `trustedDependencies`.
- pnpm's `minimumReleaseAgeExclude` has no Bun counterpart here, so `scripts/bump-checkers.ts`, `scripts/checker-age-exceptions.ts` and their tests are gone. Bump `tsrs` and `@yielded/effect-tsrs` by hand in the package manifests and run `bun run typecheck:parity`.
- Alchemy resource identities are renamed: stack `MightyBoard`, state store `alchemy-state-store-mighty-board-state-store`, Turbo cache team `mighty-board`.
- `@effect/platform-bun` replaces `@effect/platform-node` everywhere. `NodeCrypto` becomes `BunCrypto`, whose layers still come from `@effect/platform-node-shared`, so `tsconfig` allow-lists name both modules.
- Code mode is cut. The invoker (`invokerFor`) and catalog helpers stay in `packages/capability` because devtools' `rat_call` and `rat_describe` use them; the sandbox runtime, `toCodeMode` and their tests are deleted.
- With `mcp --devtools` over stdio, direct tool calls are not recorded by the call log (REST calls are, see `apps/cli/test/serve.test.ts`). The old end-to-end test only recorded through code mode. Not fixed here.
- Auth runs plain Better Auth `1.7.23` with `@better-auth/oauth-provider` and `@better-auth/api-key` at the same pin, not the Alchemy Better Auth wrapper. MCP access tokens are opaque (`disableJwtPlugin`), hashed with SHA-256, and verified in process. The Postgres path (`pg` plus Better Auth migrations at startup) has no automated test yet; every auth test runs on the in-memory adapter. The `/sign-in` page named as the OAuth `loginPage` belongs to the web app and does not exist yet.
- Lint rules that only guarded deleted code are removed: `learn-snippet-idiom`, `audited-content-regex`, `no-code-snippets-in-runtime`, and the events-cartridge boundary checks, with their tests.

## Packages

- **`@mighty-board/catalog`**:
  - Path: `packages/catalog`
  - Role: Private monitoring Domain model, kept as the reference for Alchemy Domain models. `Item` owns observations and Keep/Drop decisions per canonical URL. Its event log is authoritative; `ItemHistory` is a rebuildable summary with cursor-paged event history. `CatalogIndex` writes replay-idempotent `stream:seq` rows through `CatalogStore`; native `Rising` and `RepeatAuthors` Queries read that derived index with bounded windows and keyset pages. The memory store runs in stories. The domain package imports only `@alchemy.run/domain` and `effect`; tests also use the test harness.
- **`@mighty-board/capability`**:
  - Path: `packages/capability`
  - Role: `defineContract`, `implement`, and the `toCommand`, `toHttpApi`, `toToolkit`, `toRpc`, and browser-safe `toWebMcp` projections, plus `invokerFor` and the catalog helpers that devtools uses
- **`@mighty-board/core`**:
  - Path: `packages/core`
  - Role: `inspectFile` contract, handler, lifecycle machine and `FileInspector`; `ConfigService` and `AppConfig`; the typed flags port, declarations, ladder and ledger engine with the `flip_feature_flag`, `record_flag_evidence` and `read_flag_ledger` contracts; the fence tests for the lint plugins, landmines and VCS policy
- **`@mighty-board/database`**:
  - Path: `packages/database`
  - Role: Database cartridge: the `RunLog` service and the `DatabaseVendor` choice (D1 or Hyperdrive Postgres), with each vendor's schema, migrations, and resources.
- **`@mighty-board/auth`**:
  - Path: `packages/auth`
  - Role: Better Auth cartridge. `PrincipalResolver.resolve(headers)` returns a `Principal` (`user:<id>`, kind `person`, `token` or `mcp`, optional `profile` from `X-Board-As` or the MCP client's name) from an `mbk_` API token, an MCP OAuth access token, or a session cookie. `ApiTokens` creates, lists and revokes hashed API tokens. `AuthRoutes.handle` serves `/api/auth/*`, the two `/.well-known` documents and the `/consent` page for the server to mount. `AuthConfig` reads `PUBLIC_URL`, `AUTH_SECRET`, `DATABASE_URL` (`parseDatabaseUrl` turns it into a `DatabaseTarget`: Postgres through `pg`, SQLite through `bun:sqlite`; Better Auth migrations run at every start), the GitHub pair and the sign-up policy (`AUTH_SIGNUP` closed, invite or open, `AUTH_INVITES`, `BOARD_OWNERS`), enforced in a Better Auth user-create hook; `People` looks people up by email and announces new ones. The server's `AccessControl` turns `BOARD_OWNERS`, `BOARD_GRANTS` and the first person to sign up into the engine's live `Policy`; tests pass `AuthConfig.settings({ database })`, which defaults to `sqlite::memory:` (a real SQLite, never a memory adapter). `@mighty-board/auth/devtools` adds `runAsPerson`, the dev-only `rat_test_person` capability, and `testPersonLayer`
- **`@mighty-board/flags`**:
  - Path: `packages/flags`
  - Role: Typed flags cartridge: scoped evidence ladders, Config and memory adapters, cartridge-owned Alchemy KV, and a default Durable Object ledger. Core owns declarations and the flag contracts. Only the CLI mounts operator capabilities; its default composition has no live ledger
- **`@mighty-board/board-log-domain`**:
  - Path: `packages/board-log-domain`
  - Role: Durable `BoardLog` adapter. `BoardLogModel` is an Alchemy Domain model: aggregate `BoardLogAggregate` per board (state `{ head }`, command `Append` with `expectedHead`, rejection `HeadMismatch`) plus a passthrough view `BoardFeed`. Events are stored as their encoded JSON. `domain({ boardId })` is the Layer that implements the engine's `BoardLog` port (deterministic `commandId`, read-your-writes `atLeast`, one live read per board fanned out by a `PubSub`). `domainInMemory()` hosts it for this package's tests; `domainRivet({ pool, main, handler })` and `domainCloudflare()` host it on Rivet or Cloudflare Durable Objects (typechecked here, not run). Tests run the engine's `boardLogConformance` and claim-race properties on `domainInMemory`, under a live clock because Domain's reads wait on real time
- **`@mighty-board/board-log-sql`**:
  - Path: `packages/board-log-sql`
  - Role: The server's `BoardLog`, over Effect's `SqlClient`, portable between Postgres (`@effect/sql-pg`) and SQLite (`@effect/sql-sqlite-bun`). `boardLogSql({ boardId, pollInterval? })` creates `board_events (board_id, seq BIGINT, payload TEXT, PRIMARY KEY (board_id, seq))` if missing and appends in one transaction that checks the head; a primary-key conflict from a concurrent writer is also `HeadMismatch`. Events are the engine's encoded JSON. One pump per board per process reads new rows and publishes them to a `PubSub`: instantly after this process's own append, and every `pollInterval` (default 30 s) for rows another server instance wrote. Tests run the engine's `boardLogConformance` on SQLite `:memory:` always and on Postgres when `TEST_DATABASE_URL` is set, plus a concurrent-writer property, cross-instance polling and a restart on one SQLite file
- **`@mighty-board/devtools`**:
  - Path: `packages/devtools`
  - Role: devtools cartridge: `CallLog`, `record`, and the `rat_*` capabilities that list, read, dispatch, replay, and diff capability calls
- **`@mighty-board/turbo-cache`**:
  - Path: `packages/turbo-cache`
  - Role: Thin project declaration of `alchemy-turbo-cache` `0.1.0`, pinned to Git commit `b38115bee650aceb6e7dd1eb503209a4d32a5381`. The external package owns the binary-protocol Worker, lifecycle-expiring R2 bucket, team-scoped writer and opt-in reader credentials and read-only state-to-stdin handoff. The Stack includes it with `yield* turboCache`. The local seam test preserves the exact four resource FQNs and both credential handoffs. The README records trust limits and removal steps.
- **`@mighty-board/board`**:
  - Path: `packages/board`
  - Role: Board engine over a `BoardLog` port (`Board` service, typed errors, event schemas), plus the operation contracts (`contracts.ts`, browser-safe, exported as `boardContracts`) and their capabilities (`capabilities.ts`, `boardCapabilities`), which read the caller from `CurrentActor`. Webhook registrations (`webhook.created`, `webhook.deleted`) and sync/delivery cursors (`consumer.advanced`) are log events; webhook events never appear in event feeds because they hold secrets. `Board.inspect`, `tail`, `consumerAdvance` and `canRead` are the in-process seams for workers. `Integrations` is the service the server provides for `integration_providers` and `telegram_set_webhook`. `webhook-signature.ts` signs and verifies `X-Mighty-Board-Signature`.
- **`@mighty-board/client`**:
  - Path: `packages/client`
  - Role: Typed client for `/api/v1`, built from `@mighty-board/board/contracts`. `make` is the Effect client (one method per operation, plus an SSE `events` stream); `createClient` is the promise facade for non-Effect apps. Failures arrive as `BoardApiError` with the stable error code. `client.attachments.upload(file)` uploads a file and returns `{ id, name, type, size }`.
- **`@mighty-board/server`**:
  - Path: `apps/server`
  - Role: Bun HTTP service on one port (`PORT`, default 4100). `makeApp` composes `AuthRoutes` first, then `/mcp` (`toMcpServer`), `/api/v1/*` and `/api/v1/openapi.json` (`toHttpApi`), `/api/v1/events` (SSE or long-poll), `/rpc` (`toRpc`), and `apps/web/dist` at `/`. Every non-auth route resolves the caller with `PrincipalResolver` into `CurrentActor` and records presence. `MIGHTY_BOARD_DEV=1` binds 127.0.0.1, seeds a demo person (password printed at startup), a token, and a few channels, a thread and a task. `bun run dev` at the root builds the web UI and starts this mode, so `http://127.0.0.1:4100` shows the real board. `src/mcp-options.ts` holds the MCP name and task support; `src/board-skill.ts` loads `skills/board` (served as `skill://board` and at `/api/v1/skills/board`); `src/mcp-resources.ts` serves and watches the `board://` resources; `src/mcp-wait.ts` swaps in `board_wait` and `task_claim` handlers that hold past 25 s in slices of 10 s with progress. `BOARD_LOG=sql` (default) stores the log in `DATABASE_URL` through `@mighty-board/board-log-sql` with `BOARD_ID`; `BOARD_LOG=rivet` reaches a Rivet pool (`src/board-log.ts`, `src/database.ts` builds the `SqlClient` layer). Dev mode seeds the demo channels only when the board has no channel yet and signs the demo person in again on later starts. `src/integrations/` is the sync bridge (`Sync` service): `POST /api/v1/integrations/{provider}/webhook` is verified by the provider's signature and stored as a private `inbound.received` log event (deduped by provider key and raw id) before the 200; one inbound worker per provider key tails the log from its `sync:inbound:<key>` cursor and maps each `InboundEvent` onto `post`, `reply`, `edit`, `remove` or `react`, attributed as principal `<key>` with profile `<key>:<platform user id>` (`slack:U123 via slack`), and dedupes and ignores echoes through the `message.synced` external index. A per-provider-key lock covers one outbound delivery attempt plus its `message.synced` record and one inbound apply, never retries or backoff; provider HTTP calls time out (`RequestTimeout` in `packages/sync/src/http.ts`). An outbound worker tails the log and delivers board messages to linked platform threads; the webhook worker runs one fiber and cursor per registered app webhook, so a dead endpoint only delays itself, and POSTs matching events with `X-Mighty-Board-Signature`. Workers keep `consumer.advanced` cursors in the log. Links come from `<PROVIDER>_CHANNEL_MAP` and `integration_link`; `src/integrations/access.ts` keeps `AccessControl` granting each provider key `read`, `post`, `react` and `label` on its linked channels, and a refused (`forbidden`) inbound event holds its cursor instead of dropping. `src/attachments/` holds the `AttachmentStore` port (`put`, `get`, `head`) with a `local` directory adapter and an `r2` S3 adapter (SigV4 over `fetch`); `POST /api/v1/attachments` (raw body, at most 4 MB, `x-board-filename`) and `GET /api/v1/attachments/:id` (uploader or a reader of a message that carries it; `content-security-policy: sandbox`; only images, video and plain text inline) are mounted in `app.ts` and added to the OpenAPI document by hand because the HTTP projection has no binary bodies. Uploads are `attachment.uploaded` log events (hidden from feeds), and posts naming an unknown id fail with `invalid_request`. `ATTACHMENTS=local|r2`, `ATTACHMENTS_DIR`, `R2_*`, `MCP_SESSION_IDLE_SECONDS`, `MCP_MAX_SESSIONS` and `MCP_MAX_SESSIONS_PER_PRINCIPAL` are declared in `.env.schema`. The `Dockerfile` builds the server image.
- **`@mighty-board/cli`**:
  - Path: `apps/cli`
  - Role: Composition root: `stats`, `openapi`, `serve [--devtools]`, `mcp [--devtools]`, the flag commands, and `board <operation>`, which projects the board contracts with `toCommand` and runs them against a server through `@mighty-board/client` (`MIGHTY_BOARD_URL`, `MIGHTY_BOARD_TOKEN`, `MIGHTY_BOARD_AS`). `src/surfaces.ts` is the only place projections are instantiated; `src/command.ts` maps them to subcommands; `src/cli.ts` provides `FileInspector` and the Bun platform
- **`@mighty-board/web`**:
  - Path: `apps/web`
  - Role: The board UI, a static Vite SPA on Effect UI (`@effect/ui`, `@effect/ui-kit`, effectcn copies in `src/ui/`) and Tailwind v4 on the design tokens in `src/styles/`. Views talk only to the `BoardClient` service (`src/client/board-client.ts`). `demo` (`src/client/demo/`) runs `Board.layer` over `BoardLog.memory` in the tab with seeded channels, people, agents and tasks in every state, plus a simulator; `remote` (`src/client/remote/`) uses the Better Auth session cookie, reads `/api/v1/events` as SSE over `fetch` (named frames, `Last-Event-ID` resume, JSON codec for `seq`), and runs board operations through an `RpcClient` over `toRpcGroup(boardContracts)` against `/rpc` (`RemoteOperations`, `src/client/remote/operations.ts`). Claim tokens from `task_claim` and `task_create` stay in the tab (`src/client/claims.ts`, shared with the demo client); API tokens use Better Auth's `/api/auth/api-key/*` endpoints. `VITE_BOARD_MODE=demo|remote` picks one; unset probes the server and falls back to demo. The UI folds the event stream into its own view model (`src/domain/board-view.ts`), checked against the engine's fold by property tests. Build output: `apps/web/dist`
- **`@mighty-board/infra`**:
  - Path: `apps/infra`
  - Role: Alchemy stacks. `alchemy.run.ts` is the base stack (Turbo cache). `targets/docker-rivet.ts` deploys to a Docker Swarm engine (Rivet control plane and pool running the board log Domain model from `src/rivet-node.ts`, Postgres 17, R2 unless `ATTACHMENTS=local`, the gateway from `apps/server/Dockerfile` with `BOARD_LOG=rivet`). `targets/cloudflare.ts` hosts the board log on Durable Objects; its gateway is a documented gap. `bun run plan:docker|plan:cloudflare|deploy:docker|deploy:cloudflare`; `docs/deploy.md` has prerequisites and backups. `docker-compose.yml` at the root is the quick-start only.

Removed from rat-stack: `apps/site`, `apps/web`, `apps/catalog`, and the packages `deploy`, `check-harness`, `intake-live`, `subscriber-delivery`, `events`, `basin`, `crash`, `lore`, `wiki`, `learn`, `mdfx`, `og`, `code-snippets` and `motion`, plus `.brain/`, the content, deploy, cafe and tokenmaxx scripts, and the skills that served them.

## Nouns

- **Contract**:
  - Home: `packages/core/src/contracts.ts`
  - Runtime job: Shared name, schemas, failure, annotations, and approval setting.
- **Capability**:
  - Home: `packages/core/src/inspect-file.ts`
  - Runtime job: Binds one contract to its server-side handler with `implement`.
- **Projection**:
  - Home: `packages/capability/src/to-<surface>.ts`
  - Runtime job: Expose implemented capabilities on one runtime surface.
- **Cartridge**:
  - Home: `packages/<name>/src/`
  - Runtime job: One Layer with its own infrastructure; it must pass the cartridge test in `VISION.md`.
- **Machine**:
  - Home: `packages/core/src/<name>-machine.ts`
  - Runtime job: Own one finite domain lifecycle.

## Commands

- **`bun install`**: Install workspace dependencies and build `alchemy-turbo-cache`
- **`bun run check`**: Lockfile freshness, env schema, typecheck, Turbo input coverage, landmines, formatting, and type-aware linting
- **`bun run lint`**: Type-aware lint plus format check only
- **`bun run fix`**: Apply Oxfmt and safe Oxlint fixes
- **`bun run test`**: Security-audit tests, then every workspace's tests through Turborepo (`bunx --bun vitest run`)
- **`bunx --bun vitest run --changed`** inside a package: Vitest inner loop while iterating. The full gate still runs before committing and shipping, and CI always runs everything
- **`bun run build`**: Compile package outputs
- **`bun run dev`**: Build the web UI and its server dependencies, then run the server in dev mode on `127.0.0.1:4100` with the demo person, token and board printed at startup
- **`bun run typecheck`**: Strict effect-tsrs checks for workspaces and root scripts
- **`bun run typecheck:tsc`**: Patched `tsc` for workspaces and root scripts; runs at checker bumps, not in CI
- **`bun run typecheck:fast`**: Fast feedback in seconds; no Effect diagnostics; `bun run check` is still the gate
- **`bun run typecheck:parity`**: Compare effect-tsrs and patched `tsc` errors and exit verdicts
- **`bun run cli -- ...`**: Build and run the CLI
- **`bun run vendor:agent-sources`**: Shallow-clone Effect, effect-solutions, xstate, alchemy, better-auth mirrors into `.agent_sources/`
- **`bun run infra:plan`**: Preview the Alchemy Stack diff without applying
- **`bun run infra:deploy` / `bun run infra:destroy`**: Apply or tear down the Stack (asks for approval)
- **`bunx lefthook install`**: Install git hooks (also via `prepare`)
- **`bunx turbo run check test build --summarize`**: Required validation before claiming a change is ready; leaves a Turbo run summary
- **`bun run turbo:summary --surface local`**: Print one safe JSON line per `.turbo/runs/*.json` artifact; surfaces are `pr`, `main`, `nightly`, and `local`

Node `24.18.0` stays installed for the tools listed under Recorded drift. Put it on `PATH` before running `bun run check` or committing.

Turbo and our `alchemy-turbo-cache` cartridge are core CI/CD infrastructure. Every CI/CD path must run its build, check, and test work through Turbo. Every invocation must leave a summary: pass `--summarize` or set `TURBO_RUN_SUMMARY=true`. PR/main CI and the uncached nightly publish the JSONL cache story in the job summary and alongside raw run artifacts. Only trusted CI receives the writer token and signing key. Deploy, local and agent gates will take the read-only token (`bun run turbo-cache:token --role reader`) with `TURBO_CACHE=remote:r`; see `packages/turbo-cache/README.md`. Consumer wiring is not implemented yet.

Run `bun run fix` only when you intend to rewrite files. Finish with `bunx turbo run check test build --summarize`.

## Deploy

`docs/deploy.md` chooses between the Docker Swarm + Rivet target and the Cloudflare target. `bun run infra:plan` previews the Turbo cache Stack; `bun run plan:docker` and `bun run plan:cloudflare` preview the targets. Deploys need approval.

## Fence (cheating is uncomfortable)

Why lives in `AGENTS.md` / `VISION.md`. The stack and hooks are the enforceable fence. Fence wins over prose.

- Lefthook pre-commit runs `bun run check` and `bun run test`. `check` runs strict effect-tsrs; floating Effects and warning-level Effect diagnostics fail. CI type-checks through `check` only.
- Agents must not use `git ... --no-verify` (or equivalent hook bypass)
- Blocked by: Pi `.pi/extensions/git-interceptor`, Cursor `.cursor/hooks.json`, Claude Code `.claude/settings.json`
- Policy source: `scripts/vcs-command-policy.js`

If a hook fails, fix the failure. Do not disable the fence.

## Source-first Effect / XState work

Before writing, reviewing, or refactoring Effect or XState code, read the installed Effect package's `AGENTS.md` first, for example `packages/core/node_modules/effect/AGENTS.md` (or `node_modules/effect/AGENTS.md` in the hoisted layout). It ships with the installed version, so it is never stale. Then inspect vendored source for the pinned versions. Populate mirrors:

```sh
bun run vendor:agent-sources
# or
./scripts/vendor-agent-sources.sh --refresh
```

Inventory: `.agent_sources/README.md` is generated in the local source mirror and is not part of this repository.

- **Effect Schema, Context.Service, CLI**: `.agent_sources/github.com/Effect-TS/effect/`
- **Idiomatic Effect**: `.agent_sources/github.com/kitlangton/effect-solutions/`
- **XState**: `.agent_sources/github.com/statelyai/xstate/`
- **`@xstate/effect` (v6 Effect bridge)**: `.agent_sources/github.com/statelyai/xstate/packages/xstate-effect/` (`README.md`, `docs/`, `src/*.test.ts`)
- **Alchemy resources, Cloudflare, AWS**: `.agent_sources/github.com/alchemy-run/alchemy/` and https://alchemy.run/llms.txt

Refs are derived from the workspace pins, so bumping a package and re-running the script keeps them matched. Mirrors are reference material, not runtime dependencies. Exclude them from typecheck, test, lint, and format.

## Source control

Preserve existing work. Inspect status before editing, stage only files changed for the current task, and do not commit generated output, secrets, or populated `.agent_sources/github.com/` trees. Use the repository's existing source-control tool; do not initialize or migrate one without approval. Never pass `--no-verify` to git.

## Project law

- One contract, every surface. For Alchemy Domain models, follow the durable-state rule below: the model's Api is its contract. Elsewhere, define schemas and metadata with `defineContract`; bind a server-side handler with `implement` and add the capability to `capabilities`. CLI, HTTP, MCP, RPC, and WebMCP are projections in `packages/capability`. Do not add a command, route, or tool handler that bypasses its contract.
- Schemas are the contract. Input, output, and failure are Effect `Schema`; JSON Schema and OpenAPI are derived from them, never hand-written.
- Durable state belongs to Alchemy Domain. State that outlives a request and has rules about allowed changes lives in a Domain model. Its aggregates, sagas, and atomic commits own that lifecycle. Its Api is the contract, and Domain's own HTTP, MCP, and CLI projections are its surfaces. A model never duplicates its aggregate in XState, and its Api never gets a second hand-rolled capability layer.
- In-process lifecycles are machines. Finite modes, retries, and cancellation inside one process live in XState machines started with `createEffectActor`; side effects live in declared `createEffectLogic` actors, never inline. Durable lifecycles follow the Alchemy Domain rule above.
- Gardener rule: add a lint rule before cleaning up a bad pattern. Prefer shrinking lint baselines; growth is allowed with a one-line reason in the PR. The routine is `skills/gardener`; before simplifying or replacing a design, run `skills/uncomplect`.
- Refresh peers, versions, and tiers after every bump of Effect, Alchemy, XState, or `@xstate/effect`.
- Tautological tests considered harmful.
- Change-detector tests considered harmful.
- Do not create regression tests for bug fixes without a genuine gap in behavior testing.
- Prefer property and model tests over example tests. A domain rule is an `it.prop` over Effect `Arbitrary` inputs; anything with history (sessions, retries, lifecycles) is a model checked over generated command sequences. Keep example tests for seams. Plant a bug before trusting a new property: it must fail.
- Errors are part of the interface. Name the failure, keep its source context, say how to fix it, and fail at the boundary. Fence messages (lint rules, startup failures, deploy refusals, the VCS policy) read `<what>. <why>. Fix: <step>`, and the step names a command, file, or replacement in a code span; `packages/core/test/fixtures/fence-message.ts` is the grammar the fence-message tests check.
- No comments in code. `no-comments/no-comments` (`scripts/oxlint-plugin-no-comments.ts`) bans them, after Lauren Tan's Dune rule: agents copy comments, and a comment that explains a workaround spreads the workaround. Say it in a name, a type, a test, a commit message, or a doc. Two kinds survive: tool directives, with the reason inline after `--`, and a one-line `SAFETY:` invariant above a type assertion. TypeScript's `@ts-expect-error`, `@ts-ignore`, and `@ts-nocheck` count as directives here; `typescript/ban-ts-comment` decides which may stay, so write `// @ts-expect-error -- <reason>`. `--fix` deletes prose, so move anything a comment knows into a name, a test, or the commit before running it. Plain JS files keep JSDoc blocks made only of type tags. Credit for borrowed code lives in `PROVENANCE.md`.
- Diagnostic overrides are targeted and explained: `// @effect-diagnostics-next-line <rule>:off -- <reason>`. File-level overrides exist only at projection boundaries (`packages/capability/src/to-toolkit.ts`, `packages/capability/src/invoker.ts`, `packages/capability/src/to-rpc.ts`) and in process-spawning test files.
- Lint overrides follow the same rule: `// oxlint-disable-next-line <rule> -- <reason>`. Every type assertion carries a one-line `SAFETY:` comment naming the invariant it relies on. `unicorn/throw-new-error` is off because `Schema.TaggedError(...)` looks like a throw to it. Anti-slop overrides exist only where a type is erased on purpose (the projections in `packages/capability`, the lint plugin's AST walker); anywhere else, parse the value at its boundary with Effect `Schema`.
- `no-comments/directive-reason` (`scripts/oxlint-plugin-no-comments.ts`) enforces the reason: every `oxlint-disable*` or `eslint-disable*` comment without text after `--` fails lint.
- Pins stay exact. A vendored dependency carries a removal rule in `vendor/README.md`.

## Architecture

- `rat-stack-boundaries/no-core-adapters` keeps provider adapters out of core. Core owns job-shaped ports; adapter packages implement them, and apps provide them at composition.
- `rat-stack-boundaries/no-cross-layer-imports` enforces dependency direction: `apps/cli` -> `packages/core` -> `packages/capability` -> Effect/XState. Packages do not import apps; `packages/capability` does not import domain code; `apps/infra` owns its Stack wiring. Core depends on `capability` for `defineContract` and `implement`.
- `rat-stack-boundaries/no-browser-server-imports` applies to `apps/*/src/features/**` and `apps/*/src/client/**`. Browser modules may import only `@mighty-board/core/contracts`, `@mighty-board/capability/rpc-group`, and `@mighty-board/capability/web-mcp` from these packages; they cannot import handler modules. `rat-stack-boundaries/no-feature-transport` applies to `apps/*/src/features/**`. The web UI returns in a later slice.
- `rat-stack-boundaries/no-hand-rolled-surface` keeps `Rpc.make`, `RpcGroup.make`, `HttpApi*`, `Tool.make`, and `Toolkit.make` inside `packages/capability`; everything else projects contracts. The same rule reserves `registerTool` for `packages/capability/src/to-web-mcp.ts`. `rat-stack-boundaries/no-browser-globals-on-server` keeps `window`, `document`, `navigator`, and web storage in `apps/*/src/client/**` and `apps/*/src/features/**`.
- `rat-stack-patterns` (`scripts/oxlint-plugin-patterns.ts`): `contract-binding-matches-name`, `no-module-level-mutable-state`, and `acquire-release-constructs-in-acquire-body`, among others.
- `packages/core/src/file-inspector.ts` is the reference service shape: a `Context.Service` class whose `make` captures its dependencies so its methods carry no requirements, with `static layer` beside it. `packages/core/src/config-service.ts` derives a service from Effect `Config`; `AppConfig` is the instance and mirrors `.env.schema`.
- `packages/core/src/inspect-machine.ts` is the reference shape for a lifecycle: the machine owns states, declared `createEffectLogic` actors own side effects and typed failures, `join` plus `Effect.orDie` hands the outcome back to Effect.
- Effect-backed machines start only under `createEffectActor`, never `createActor`. Only actions and actors declared in `setupEffect` contribute to the actor's requirements; the `xstate-effect/no-inline-effect` lint rule enforces the inline cases.
- `packages/capability/src`: `contract.ts` defines shared contracts; `implement.ts` binds typed handlers and adds approval requirements; `to-command.ts`, `to-http-api.ts`, `to-toolkit.ts`, and `to-rpc.ts` project implemented capabilities. `to-rpc-group.ts` builds the contract-only client group; `to-rpc.ts` derives the server group from those same contracts. `to-web-mcp.ts` registers browser tools from contracts and dispatches through a supplied RPC client. `invoker.ts` and `catalog-model.ts` serve devtools.
- Devtools are capabilities: `devtools(capabilities)` adds the `rat_*` capabilities, and a dev composition provides the recording layer from `devtoolsLayer()` through `CallWatch` (`@mighty-board/capability/call-watch`). `implement` reads that ambient reference once per call and surrounds the approval-gated handler, so denied calls are recorded too; the default is a no-op. `aroundHandlers` stays as the explicit wrapper over one capability list. Machines report through `watchActor` (`@mighty-board/capability/actor-watch`); `rat-stack-patterns/watch-effect-actors` requires the call. `devtools(capabilities, { runAs })` records each call's identity and lets `rat_call` take `as`; the composition root passes `runAsPerson` from `@mighty-board/auth/devtools`, so devtools never imports auth. `rat-stack-boundaries/no-devtools-in-production` keeps `@mighty-board/devtools` and `@mighty-board/auth/devtools` in `apps/*/src/dev/**`, `apps/cli`, and tests. `--devtools` binds `127.0.0.1` only.
- `apps/cli/src/surfaces.ts` is the only place projections are instantiated. `apps/cli/src/command.ts` maps them to subcommands; `apps/cli/src/cli.ts` is the composition root.

## Worker autonomy ladder

A worker acts at the lowest rung that applies. Climb only when the rung below does not cover the step.

- **0 — Do it**: Fix your own red CI, failing hook, or stale git snapshot. Arm a wait watch. Read, edit, and test inside your write scope.
- **1 — Do it and report**: Commit on your branch. Tighten a test. Edit docs or the Brain. Report what changed and which checks ran.
- **2 — Ask the desk or owner**: A choice that changes scope, a guarantee, or the design, where the repo does not decide.
- **3 — Owner sign-off**: Everything in "Needs owner sign-off" below.
- **Never — Do not do this**: `--no-verify` or any hook bypass. Merging or deploying as a worker. Force-pushing. Secrets or customer data in a PR.

At rung 2 or 3, ask one question with a recommendation. Keep doing independent work while you wait. Red CI is work, not a question: reproduce it, fix it, and push.

Never end a turn "waiting" without a wake. Procedure: `skills/rat-stack-mode/principles/own-your-wait.md`.

## Boundaries and sign-off

- Safe by default: adding a capability in `packages/core` and wiring it into `capabilities`; new or tightened tests; a targeted diagnostic override with a written reason; README, AGENTS.md, and docs edits; tightening a lint rule; adding or changing a dependency at an exact pin, once a cold `rm -rf node_modules && bun install --frozen-lockfile` and the full gate pass; any change under `apps/infra`, and `bun run infra:deploy` once `bun run infra:plan` shows only the intended diff and the gate passes.
- Needs owner sign-off: any edit to `oxlint.config.ts`, the diagnostics map in `tsconfig.base.json`, `lefthook.yml`, or `scripts/vcs-command-policy.js` that loosens the fence; `bun run infra:destroy`, and a deploy whose plan replaces or deletes a resource; widening permissions or adding a runtime that reaches the network; exposing `serve` or `mcp` beyond localhost; vendoring a package as a `file:` tarball; deleting `.agent_sources/` or `vendor/`.
