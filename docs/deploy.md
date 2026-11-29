# Deploying mighty-board

Pick one target. Each target is its own Alchemy stack with its own state, so changing target later is a fresh deploy, not a migration.

| Target | File | Use it for | State |
| --- | --- | --- | --- |
| Quick-start | `docker-compose.yml` | Trying the board on one machine | Postgres volume (events, people, tokens) |
| Docker Swarm + Rivet | `apps/infra/targets/docker-rivet.ts` | Self-hosting for real | Alchemy local state |
| Cloudflare | `apps/infra/targets/cloudflare.ts` | Hosting the durable log on Durable Objects (partial, see gaps) | Cloudflare state store |

## Quick-start: Docker Compose

Not a production target. The server runs `BOARD_LOG=sql` against the Compose Postgres (`DATABASE_URL`), so the event log, people, API tokens and OAuth clients all live in the `postgres-data` volume and survive `docker compose restart server` and `docker compose down` (not `down -v`).

```sh
export AUTH_SECRET=$(openssl rand -hex 32)
docker compose up --build
```

The server listens on `http://127.0.0.1:4100`. Stop it with `docker compose down`; add `-v` to delete the Postgres volume.

Without Compose, the server needs no database setup at all: `DATABASE_URL` defaults to `sqlite:data/board.db` (a file under the server's working directory, directory created on start; in the Docker image `/app/data`, owned by the `bun` user, so mount a volume there to keep it). Set `DATABASE_URL=postgres://user:password@host:5432/database` to use Postgres instead. One server process per SQLite file; several server instances need Postgres.

## Access and integrations

Both the Compose quick-start and the Docker target pass these variables from the operator's environment (Compose also reads `.env`) to the server. Unset variables are not passed. The Docker target passes tokens and secrets as redacted values.

Who gets in (read by the server; production defaults to `closed`):

- `AUTH_SIGNUP`: `closed` (default) admits only verified emails in `BOARD_OWNERS`, plus the very first person when `BOARD_OWNERS` is empty. `invite` also admits verified emails in `AUTH_INVITES`. `open` admits anyone. Dev mode (`MIGHTY_BOARD_DEV=1`) defaults to `open`.
- `BOARD_OWNERS`: comma separated principal ids (`user:<id>`), emails, or `*`. Owners can do everything: create channels, link integrations, register webhooks. Principal ids always work. An email counts only for a verified address: email and password sign-up does not verify anything, so anyone could register an address they do not own and be taken for that person. Today an address is verified when the person signs in with GitHub (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`) and GitHub vouches for it; the board has no email sender, so there is no verification mail. Prefer principal ids. With no owners configured, the first person to sign up becomes the only owner (bootstrap), whoever reaches the sign-up form first, so sign up yourself before you expose the board. To move to ids, bootstrap, read your principal id from the `me` operation (`POST /api/v1/me`), then set `BOARD_OWNERS=user:<id>`; once any owner is configured the bootstrap is off.
- `BOARD_GRANTS`: per-channel permissions for everyone else, `pattern=principal,principal:perm+perm` joined by `;`, for example `eng/=user:abc,bob@example.com:read+post;docs/=*:read`, or a JSON array of `{channels, principals, can}`. A pattern is `*`, a prefix ending in `/`, or an exact channel. Permissions are `read`, `post`, `react`, `label`, `manage`. Channels a person cannot read answer as not found.
- `AUTH_INVITES`: comma separated emails admitted under `invite`, only once verified (GitHub sign-in). Emails in `BOARD_GRANTS` follow the same rule: they match only verified people; use principal ids for the rest.
- `ATTACHMENTS`: `r2` or `local`; the Docker target defaults to `r2`.

Integrations stay off until configured. Set the provider's secrets and its channel map, then register the webhook URL `PUBLIC_URL/api/v1/integrations/<provider>/webhook` with the provider:

- Slack: `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN`, `SLACK_BOT_USER_ID`, `SLACK_BOT_ID`, `SLACK_KEY`, `SLACK_CHANNEL_MAP`.
- Linear: `LINEAR_WEBHOOK_SECRET`, `LINEAR_API_KEY`, `LINEAR_SELF_USER_ID`, `LINEAR_TEAM_ID`, `LINEAR_KEY`, `LINEAR_CHANNEL_MAP`.
- GitHub: `GITHUB_WEBHOOK_SECRET`, `GITHUB_TOKEN`, `GITHUB_BOT_LOGIN`, `GITHUB_KEY`, `GITHUB_CHANNEL_MAP`.
- Telegram: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_KEY`, `TELEGRAM_CHANNEL_MAP`.
- GitHub sign-in: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`.

What integrations may do: each configured provider key (`slack`, `telegram`, ...) acts as its own principal and gets exactly `read`, `post`, `react` and `label` on the channels it is linked to, from `<PROVIDER>_CHANNEL_MAP` and `integration_link`, updated live as links change. It gets nothing on other channels and never `manage`, so it cannot link, unlink, register webhooks or touch channels it is not linked to; it edits or deletes only the messages it posted. Configured map links are created by the `system` actor, which holds `manage` only on the mapped channels. An inbound event for an unlinked channel is logged and not posted. An event refused for permission is logged at error level with the fix, and its cursor is held, so after you link the channel or grant access, restart the server to apply it again.

MCP sessions: `MCP_SESSION_IDLE_SECONDS` closes sessions that have no request, no open event stream and no running task for that long; `MCP_MAX_SESSIONS` caps all sessions (503) and `MCP_MAX_SESSIONS_PER_PRINCIPAL` (default 20) caps one identity (429).

The image carries the web app: `/` and `/sign-in` serve it. `.env.schema` documents every variable.

## Docker Swarm + Rivet

Prerequisites:

- A Docker engine in swarm mode. Run `docker swarm init` once (add `--advertise-addr <ip>` on a host with several interfaces). The stack does not own the swarm: destroying a `Docker.Swarm` resource runs `docker swarm leave --force`.
- Bun and `bun install`.
- `PUBLIC_URL` (the origin users reach) and `AUTH_SECRET` (32 or more random characters) in the environment.
- A Cloudflare profile only when attachments use R2 (the default). Set `ATTACHMENTS=local` to skip the bucket.

```sh
export PUBLIC_URL=https://board.example.com AUTH_SECRET=$(openssl rand -hex 32)
bun run plan:docker --stage prod
bun run deploy:docker --stage prod
```

`deploy:docker` first runs `apps/infra/src/swarm-check.ts`, which fails with `<what>. <why>. Fix: docker swarm init` when the engine is not a swarm. `plan:docker` does not need a swarm.

What it creates (15 resources in the offline plan with `ATTACHMENTS=local`):

- Rivet control plane (`rivetdev/engine:3.0.0`), its overlay network, admin token, namespace and the `RivetData` volume.
- A Rivet pool of one node that loads `BoardLogRivet` from `apps/infra/src/rivet-node.ts`, the board log Domain model.
- Postgres 17 with the `PostgresData` volume, for Better Auth (people, API tokens, OAuth clients). `DATABASE_URL` is built from a generated password. The board events themselves live in the Rivet pool's SQLite (`BOARD_LOG=rivet`).
- The gateway: the `apps/server/Dockerfile` image as a swarm service with `BOARD_LOG=rivet`, joined to the control plane's network, port `GATEWAY_PORT` (default 80) published.
- An R2 bucket `Attachments` unless `ATTACHMENTS=local`; the gateway gets `R2_BUCKET`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (export the last three, an R2 S3 API token, before deploying). With `ATTACHMENTS=local` an `AttachmentsData` volume is mounted at `/app/data/attachments`, a directory the image creates owned by the unprivileged `bun` user.

The Turbo remote cache stays in the base stack (`bun run infra:plan`).

### Backups

Rivet's single-instance control plane keeps recent writes on its own disk, and Rivet calls it a development and test setup. Back up both volumes:

```sh
docker service scale <stack>-RivetEngine=0
docker run --rm -v <RivetData volume>:/data -v "$PWD":/backup busybox tar czf /backup/rivet-data.tgz -C /data .
docker service scale <stack>-RivetEngine=1

docker exec $(docker ps -q -f name=Postgres) pg_dump -U mighty_board mighty_board | gzip > postgres.sql.gz
```

Find the volume and service names with `docker volume ls` and `docker service ls`. Stop the engine for the copy so the files are consistent. Restore by recreating the volume from the archive before `deploy:docker`, and by piping the dump into `psql`.

## Cloudflare

```sh
alchemy login
bun run plan:cloudflare --stage prod --profile <profile>
bun run deploy:cloudflare --stage prod --profile <profile>
```

Creates the `BoardLogHost` Worker with the board log Durable Objects (`domainCloudflare()`), and the `Attachments` R2 bucket. The Worker serves the Domain's own HTTP API for the board log (`BoardLogApi`).

### Gaps

- **The board gateway does not run on Workers yet.** The gateway needs Bun-specific pieces (Bun server, static files) and, more importantly, the `domain` BoardLog adapter does I/O at construction (reads the head, forks a live-read pump). A Worker must build it per request, and the first attempt failed at plan time with `ns.getByName` undefined. Until a per-request adapter exists, the Cloudflare target hosts the durable log but nothing serves `/api/v1`, `/mcp` or the UI.
- Auth on Cloudflare (Hyperdrive Postgres or D1) is not wired.
- The offline plan of the Cloudflare stack needs a Cloudflare profile (the R2 bucket looks up the account). The Worker part planned offline: 3 creates and 5 binding changes.

## Not verified

- No target was deployed. Images, the Rivet node bundle, control-plane health and the gateway's Rivet client (`BOARD_LOG=rivet`, built on a minimal `RuntimeContext` in `packages/board-log-domain/src/rivet-client.ts`) are untested against a live Rivet.
- Whether Domain's live reads over Rivet push through the WebSocket or fall back to polling is unverified; the adapter handles both because it re-reads from the cursor.
