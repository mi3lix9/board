# board: plan

The rule throughout: keep rat-stack code, including Alchemy and Domain, and change only what Bun and leaving Cloudflare Workers force. Each phase ends green on the full gate and lands as its own PR.

## Phase 0: own the repo

- Point `origin` at `github.com/mi3lix9/board` (after you confirm visibility); keep rat-stack as `upstream`.
- Rename `@rat-stack/*` → `@mighty-board/*`. Rewrite README and VISION for the board. Add Joel Hooks' MIT notice to `LICENSE` and credit in `PROVENANCE.md`.

## Phase 1: Bun

- `packageManager: bun`, workspaces in the root `package.json`, `bun.lock` replaces `pnpm-lock.yaml` and `pnpm-workspace.yaml`.
- Scripts and lefthook call `bun run` / `bunx`. Tests run with `bunx --bun vitest`. Oxlint, Oxfmt and effect-tsrs stay.
- Turborepo stays as the task runner, with the `alchemy-turbo-cache` R2 remote cache.
- Swap `@effect/platform-node` for `@effect/platform-bun` in runtime code.

## Phase 2: cut Workers and the ratstack.sh site

Follow the README's Keep or cut steps.

- **Cut:** `apps/site`; `deploy`, `check-harness`, `intake-live`, `subscriber-delivery`, `events`, `basin`, `crash`, `lore`, `wiki`, `learn`, `mdfx`, `og`, `code-snippets`, `motion`; the D1 and Hyperdrive vendors in `database`; the KV/Durable Object ledger in `flags` (defaults only).
- **Keep:** `apps/infra` (moved to Docker), `apps/catalog` and `packages/catalog` as the working Domain example to rehost, `turbo-cache`, `capability`, `core`, `auth`, `database` (Postgres only), `devtools`, `flags` (defaults), `apps/web`, `apps/cli`.
- Keep the Durable-state-belongs-to-Alchemy-Domain rule. Drop the Worker startup checks.

## Phase 3: Alchemy on Docker

- Superseded: the Docker Swarm + Rivet target was dropped. The app deploys with the root `docker-compose.yml` (Postgres, the server, Caddy or cloudflared) and `./board`. The R2 bucket, the Cloudflare target and the Turbo cache stay in Alchemy.
- Rehost the existing catalog Domain model on `@alchemy.run/domain/Rivet` to prove the path, including a live read over WebSocket, before writing the board.
- New `apps/server`: the gateway that composes the HTTP API + OpenAPI, RPC for the UI, MCP over Streamable HTTP, the SSE stream, Better Auth routes, and the web UI, and calls entities by id.

## Phase 4: board domain

- New `packages/board`: schemas, contracts and handlers for channels, threads, messages, labels, reactions, mentions, tasks, schedules, attachments, events and grants.
- Domain aggregates on Rivet Durable Objects: one per channel (messages, threads, reactions, the event stream) and one per owner queue (tasks, leases as alarms, `needs`). Postgres read projections for search and cross-channel lists; UUIDv7 IDs.
- `board_wait` and `/events` sit on Domain live reads; attachments go to R2.
- Task lifecycle with leases and `needs`; property and model tests (claim races, lease expiry, cursor resume).

## Phase 5: auth and MCP OAuth

- Better Auth on Postgres; personal access tokens for the API.
- OAuth provider for MCP: discovery from `PUBLIC_URL`, dynamic registration that accepts loopback callbacks, PKCE, consent page in the web app.
- Agent identity (`as`) and "agent via person" authorship.

## Phase 6: UI

- Channels and threads, live feed over SSE, task queue, presence.
- Port `apps/web` from Foldkit to Effect UI (`@effect/ui` + `@effect/ui-kit`).
- Design first per the UI/UX process (references, 2–3 directions), then build.

## Later

- Other Rivet targets (Kubernetes, AWS, Fly, Rivet Cloud), Slack / Linear / GitHub sync.

## Open

- GitHub repo visibility (public or private) before Phase 0 pushes anything.
- The text of Sam Goodwin's post, if you want it to shape the plan.
