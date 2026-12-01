# Hosting the board: Rivet on Docker swarm, or Cloudflare

Status: historical. The Docker Swarm + Rivet target was removed; the app deploys with Docker Compose (`docs/deploy.md`). This sketch stays as the record for hosting the `BoardLog` Domain model on Rivet or Cloudflare.

Sketches for the two targets of the Domain-hosted `BoardLog` (see `domain-board-log.md`). Code lives in `packages/board-log-domain-spike/src/hosting/`. Nothing was deployed. Docker on this machine was left untouched: `docker info` reported swarm `inactive` before and after.

What was verified:

- Both stacks typecheck (`effect-tsrs --strict` and plain `tsc`, 0 diagnostics).
- `alchemy plan` ran offline for both, under Bun 1.4.4 and an empty local state, and listed only creates.

## Same model, two Layers

The model (`BoardLogModel`) and its Api (`BoardLogApi`) are identical. The target is one Layer provided to `BoardLogModel.layer(...)`, and a gateway that serves `api.fetch`.

|  | Rivet on Docker swarm | Cloudflare |
| --- | --- | --- |
| Domain Layer | `DomainRivet.layerDurableObjects({ name, main, handler, pool })` | `DomainCloudflare.layerDurableObjects()` |
| Where instances run | pool nodes (`oven/bun:1` plus `rivetkit`) behind Rivet's control plane | Durable Objects, one class per aggregate and view |
| Gateway | `Docker.Service` with `main` (Bun) | `Cloudflare.Worker` |
| Providers | `Docker.providers()`, `Rivet.providers()` | `Cloudflare.providers()`, `DomainCloudflare.providers()` |
| Plan for this model | 12 resources | 8 resources |
| Concurrency | parallel calls; Domain's exclusive section serialises commits | input gate |

## (a) Rivet on a one-node Docker swarm

`src/hosting/BoardLogRivet.ts`: the model Layer. It is the module the pool nodes load, so it must export the Layer under the `handler` name and must not import the gateway.

```ts
export const ControlPlane = RivetDocker.SwarmControlPlane("Rivet");

export const Pool = RivetDocker.SwarmPool("Default", { replicas: 1 }).pipe(
  Layer.provide(ControlPlane)
);

export const BoardLogRivet = BoardLogModel.layer(Layer.empty).pipe(
  Layer.provide(
    DomainRivet.layerDurableObjects({
      name: "BoardLog",
      main: import.meta.url,
      handler: "BoardLogRivet",
      pool: Pool,
    })
  )
);
```

`src/hosting/RivetGateway.ts`: the gateway, a Docker service on the control plane's overlay network.

```ts
export default class RivetGateway extends Docker.Service<RivetGateway>()(
  "BoardGateway",
  Effect.gen(function* gatewayProps() {
    const cluster = yield* Rivet.Cluster;
    return {
      main: import.meta.url,
      port: 3000,
      ports: [{ external: 3000, internal: 3000 }],
      networks:
        cluster.network?.kind === "docker"
          ? [{ name: cluster.network.name }]
          : [],
    };
  }).pipe(Effect.provide(ControlPlane)),
  Effect.gen(function* gatewayRuntime() {
    const api = yield* BoardLogApi;
    return { fetch: api.fetch };
  }).pipe(Effect.provide(BoardLogRivet))
) {}
```

`src/hosting/stack.docker-rivet.ts`: the stack.

```ts
export default Alchemy.Stack(
  "MightyBoardDockerRivet",
  {
    providers: Layer.mergeAll(Docker.providers(), Rivet.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* dockerRivetStack() {
    const gateway = yield* RivetGateway;
    return { gateway: gateway.name };
  })
);
```

Plan output (abridged): `BoardGateway`, `BoardLog`, `BoardLog/Pool`, `Default`, `Default/BoardLog`, `DefaultNodes`, `RivetAdminToken`, `RivetData` (volume), `RivetEngine` (service), `RivetNamespace`, `RivetNetwork` (overlay), `RivetNodeImage`: 10 creates and 2 binding changes.

What `SwarmControlPlane` creates: an overlay network, a named volume `RivetData`, a one-replica `rivetdev/engine:3.0.0` service with file-system storage, a generated admin token, and a namespace. `SwarmPool` creates a pool on the control plane and a swarm service running the node image with every class the pool hosts bundled in; nodes only connect out, so they publish no ports.

### What a plan and a deploy need

| Need | Plan | Deploy |
| --- | --- | --- |
| Docker engine in swarm mode | no (plan ran with swarm `inactive`) | yes |
| Docker socket access | not exercised | yes |
| Alchemy profile or cloud credentials | no | no (Docker and Rivet use the local engine and a generated token) |
| Bun | yes (`bun node_modules/alchemy/bin/alchemy.js plan <file> --stage <s> --no-input`) | yes |

Swarm setup is a host step the deployer runs once: `docker swarm init` (add `--advertise-addr <ip>` when the host has several interfaces). Or declare it in the stack: `const swarm = yield* Docker.Swarm("Swarm")`, pass `{ context: swarm }` to the control plane and gateway, and adopt an engine that is already in swarm mode with `adopt(true)`. `Docker.Swarm` destroy runs `docker swarm leave --force`, which stops every service, so the stack should not own the swarm on a shared host. Recommendation: do not declare `Docker.Swarm`; document `docker swarm init` as a prerequisite.

Node plan: the control plane keeps recent writes on its own disk only. Docs call `SwarmControlPlane` "meant for development and tests". For a real single-node self-host that is the accepted risk; back up the `RivetData` volume.

## (b) Cloudflare

`src/hosting/CloudflareGateway.ts`:

```ts
const BoardLogCloudflare = BoardLogModel.layer(Layer.empty).pipe(
  Layer.provide(DomainCloudflare.layerDurableObjects())
);

export default class CloudflareGateway extends Cloudflare.Worker<CloudflareGateway>()(
  "BoardGateway",
  { main: import.meta.url },
  Effect.gen(function* gatewayRuntime() {
    const api = yield* BoardLogApi;
    return { fetch: api.fetch };
  }).pipe(Effect.provide(BoardLogCloudflare))
) {}
```

`src/hosting/stack.cloudflare.ts`:

```ts
export default Alchemy.Stack(
  "MightyBoardCloudflare",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    state: Alchemy.localState(),
  },
  Effect.gen(function* cloudflareStack() {
    const gateway = yield* CloudflareGateway;
    return { url: gateway.url };
  })
);
```

Plan output (abridged): `BoardGateway` plus `BoardLogModel.BoardLogAggregate`, `BoardFeedView`, `BoardFeedViewRun`, `DomainBackfill`, `DomainBackfillRun` and `DomainDirectory`: 3 creates and 5 binding changes. `DomainCloudflare.providers()` is required beside `Cloudflare.providers()`; without it the deploy fails with no provider for `Cloudflare.Domain.Backfill`.

Needs: a Cloudflare account and an Alchemy profile (`alchemy login`, then `--profile`; this repo authenticates through profiles, never env vars). The plan ran with no credentials because state was empty and every row is a create; a plan against existing state reads the account. R2 for attachments uses the same profile.

## How a deployer picks a target

Options considered:

1. **Separate stack files under `apps/infra/targets/`** (recommended).
2. A single stack with a `TARGET` variable that switches the provider Layer and gateway.

Recommendation is option 1. The two targets differ in providers, in the gateway primitive (`Docker.Service` vs `Cloudflare.Worker`), and in the Domain Layer. In one file a runtime switch widens the stack's requirement type to the union of both provider sets, so a Cloudflare deploy would still demand Docker providers in the type. Separate files keep each stack's types exact, make `alchemy plan` output per target readable, and let CI plan both.

Layout:

```
apps/infra/targets/docker-rivet.ts     Stack "MightyBoardDockerRivet"
apps/infra/targets/cloudflare.ts       Stack "MightyBoardCloudflare"
packages/board-server/src/BoardServer.ts   the shared Api/fetch program, target-agnostic
packages/board-server/src/rivet.ts         BoardLogRivet Layer + RivetGateway
packages/board-server/src/cloudflare.ts    CloudflareGateway
```

Scripts: `alchemy plan targets/docker-rivet.ts`, `alchemy deploy targets/cloudflare.ts`, wrapped as `infra:plan:docker`, `infra:plan:cloudflare` and so on. The config file is the first positional argument (or `--config`), so no `TARGET` switch is needed. Each target gets its own state, so a deployer who changes target is a fresh deploy, not a migration. Moving a board's events between targets is a copy through the `BoardLog` port and is not part of this spike.

Rules to keep in the real code:

- Keep the gateway's `fetch` program (`BoardLogApi`, board HTTP, SSE, MCP) in one shared module; only the Domain Layer and the gateway class differ per target.
- On Rivet the model's Layer module must be importable by pool nodes without pulling the gateway. Split it as in the spike.
- `AGENTS.md` says infra stays in `apps/infra`. The spike keeps its stacks inside the spike package only to typecheck and plan them; the real stacks move under `apps/infra/targets/`.

## Not verified

- No `alchemy deploy` ran, so image builds, the node bundle, the control-plane health, and gateway runtime on Bun are untested.
- Live read transport on Rivet (WebSocket push vs 300 ms polling): see `domain-board-log.md`.
- The Cloudflare plan was read as a fresh stack. An upgrade path (`renamedFrom`, `legacyData`) was not exercised.
