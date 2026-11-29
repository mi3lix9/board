# BoardLog as an Alchemy Domain aggregate

Spike result for the durable `BoardLog` adapter. Code: `packages/board-log-domain-spike` (private, throwaway). Version: `@alchemy.run/domain` 2.0.0-beta.87. Everything below was run in this spike unless marked **unverified**.

## Recommendation

Use Domain. One aggregate instance per board holds the log, a one-to-one passthrough view serves reads and live events, and a thin adapter maps both onto `BoardLog`. The spike passes 8 tests on `Domain.InMemory` (ordered seq, stale head refused, race with one winner, paging, live subscribe, replay then live, `commandId` replay) and typechecks under `effect-tsrs --strict`. Two things need a real cluster before they are trusted: live-read latency on Rivet, and per-board storage cost (see Cost and limits).

## The model (as built in the spike)

```ts
export class BoardEventAppended extends Domain.Event("BoardEventAppended", {
  type: Schema.String,
  payload: Schema.Unknown,
}) {}

export class HeadMismatch extends Domain.Rejection("HeadMismatch", {
  head: Schema.Natural,
}) {}

export class Append extends Domain.Command("Append", {
  target: BoardId,
  input: { expectedHead: Schema.Natural, events: Schema.Array(NewEvent) },
  events: [BoardEventAppended],
  rejects: [HeadMismatch],
  reply: { head: Schema.Natural },
}) {}

export class BoardLog extends Domain.Aggregate("BoardLog", {
  id: BoardId,
  state: Schema.Struct({ head: Schema.Natural }),
  initial: { head: 0 },
  commands: [Append],
  decide: {
    Append: (state, command) =>
      command.expectedHead === state.head
        ? command.events.map(
            ({ type, payload }) => new BoardEventAppended({ type, payload })
          )
        : new HeadMismatch({ head: state.head }),
  },
  evolve: { BoardEventAppended: (state) => ({ head: state.head + 1 }) },
  reply: { Append: (state) => ({ head: state.head }) },
}) {}

export class BoardFeed extends Domain.View("BoardFeed", {
  from: [BoardLog],
  key: BoardLog,
  state: Schema.Struct({ head: Schema.Natural }),
  initial: { head: 0 },
  events: [BoardEventAppended],
  emit: { BoardEventAppended: (event) => event },
  evolve: { BoardEventAppended: (state) => ({ head: state.head + 1 }) },
}) {}

export class BoardLogModel extends Domain.Model("BoardLogModel", {
  aggregates: [BoardLog],
  views: [BoardFeed],
}) {}

export class BoardLogApi extends Domain.Api("BoardLogApi", {
  model: BoardLogModel,
  commands: ["Append"],
  views: ["BoardFeed"],
  streams: [],
  queries: [],
}) {}
```

Why each piece:

- **Aggregate state is only `head`.** `decide` is O(1) however long the log gets. The events are the log; Domain stores them.
- **`decide` returns an array.** All events of one `Append` commit atomically with the state change and the idempotency receipt. A two-event append got seq `[1, 2]`.
- **A stale head is a rejection, not a throw.** `HeadMismatch` carries the real head, so the engine can read the gap and retry without an extra call.
- **Clients never read an aggregate.** Reads go through a view. `BoardFeed` re-emits every event unchanged (`emit` is the identity), so its `seq` equals the aggregate's `seq`. The spike asserts this (`[1n, 2n, 3n]` from both paths). If the view ever filters or fans out, that equality breaks; keep it a pure passthrough.
- **`Domain.verify(BoardLogModel)` returns `[]`** (a spike test asserts it).

## API shapes the adapter uses

All through `BoardLogApi.clientInProcess` (resolve once per process; the client takes plain ids, not refs):

| Port call | Domain call | Notes |
| --- | --- | --- |
| `append(events, expectedHead)` | `api.Append(id, { expectedHead: Number(h), events }, { commandId })` | Receipt: `{ stream, version, events, reply }`. `version` is the last seq. Seqs are `version - n + 1 .. version`. Fails `HeadMismatch { head }`. |
| `head` | `api.BoardFeed.get(id, { atLeast })` | Returns the state or `null` (not `Option`). `null` means head 0. |
| `read(after, limit)` | `api.BoardFeed.list(id, { after, take, atLeast })` | `{ entries, cursor }`, oldest first. `entry.envelope.seq` is a `number` starting at 1; convert with `BigInt`. |
| `subscribe(after)` | `api.BoardFeed.events(id, { after })` | History from `after`, a `CaughtUp { cursor }` frame, then live. Filter frames with `Domain.Read.isEvent`. |

Port mapping, all verified: `append` → `HeadMismatchError { head: bigint }` for the stale case (RPC transport errors become defects); `read` pages by `after = lastSeq`; `subscribe(1n)` after one prior event delivered `live-1..3` as seq 2, 3, 4; `subscribe(0n)` replayed history then went live.

## Gotchas found

1. **Views lag writes.** After `Append` returns, `BoardFeed.list` can still return `[]`. The first spike run failed exactly this way. Pass `atLeast: { stream: "BoardLog/<id>", version }` to `get` and `list` to wait for the view. The adapter keeps a `Ref` of the highest version seen (from receipts and from `HeadMismatch.head`) and passes it on every read, so the process reads its own writes. A write from another process becomes visible by polling or by the live stream, or after a `HeadMismatch` (the mismatch carries the head to wait for).
2. **`events` emits a `CaughtUp` frame.** Treat it as the "history done, live now" signal if the engine needs one; filter it before mapping to log events.
3. **Client reads take the id; in-model hosts take refs.** `api.BoardFeed.list(ref)` fails with a schema error on `key`. Use the branded id.
4. **`commandId` makes a retry a replay.** A second `Append` with the same `commandId` returned an equal receipt and did not re-run `decide`, even though its `expectedHead` was now stale (test: "a retried append with the same `commandId` replays its receipt"). Derive it deterministically from the command's idempotency key so a network retry cannot double-append. Receipt retention is **unverified** (Domain stores the receipt in the instance; its expiry was not read).
5. **`payload: Schema.Unknown` must be JSON.** Storage is structured clone on Cloudflare and Rivet's KV on SQLite. No `bigint`, `Date` or class instances in payloads. The real adapter should encode board events with the board package's schemas before `Append` and decode after read; the aggregate stays event-schema agnostic.
6. **The in-memory race test proves single-writer semantics only in memory.** It shows one winner of two concurrent appends on `Domain.InMemory`. On Rivet the guarantee comes from the host (below), not from this test.
7. **Fan-out belongs in the server.** Each `subscribe` is one live read against the owning instance. Open one per board per server process and multicast to SSE and MCP clients with a `PubSub`; do not open one per client.

## Concurrency: Rivet vs Cloudflare

Cloudflare Durable Objects run one event at a time through an input gate. Rivet actors run calls in parallel. Domain does not rely on the gate: every commit runs in the host's exclusive section (`exclusively` in `DurableObjects.ts`, "Run `effect` with every other event on this instance held back"), and the Rivet host installs an `InputGate` and maps `exclusive` to `gateExclusive`. So commands to one aggregate still serialise, and the commit is one `storage.transaction`. Handlers must not keep cross-event in-memory coordination (semaphores, refs, deferreds); the board model has none. Not run against a real Rivet node in this spike (**unverified**): a stress test of N concurrent `Append`s to one board on a real pool.

## Live reads

- `Domain.protocolWebSocket`: the gateway forwards the upgrade to the owning instance, which pushes each commit. Nothing polls.
- `Domain.protocolHttp`: live reads are streamed responses that poll the owning instance every 300 ms (`POLL = Schedule.spaced("300 millis")`).
- The Domain skill file says "Neither platform holds WebSockets: serve Apis with `Domain.protocolHttp`" for Rivet, while the Rivet host's own doc comment and `connectTo`/`upgrade` code describe WebSocket live reads through the control plane's gateway. The two disagree. **Unverified** on a real cluster which one holds in beta.87. The board server is itself the only caller (it calls `clientInProcess`), so the question is how that in-process `events` stream is fed on Rivet: pushed, or polled at 300 ms. Either meets the "waiters re-check every ~30 s" fallback in `AGENTS.md`; 300 ms polling per board is acceptable for a one-node deploy but costs an actor wake per poll.

## Cost and limits

- **Events are stored twice.** The aggregate keeps `event:<seq>` rows and the `BoardFeed` view keeps its own `entry:<seq>` copy of every emitted event, in a separate instance (`BoardLogModel.BoardFeedView/<id>`). A board's log costs about 2x payload bytes. The cost is the price of reading through a view; the alternative (a Stream or Query over a projection store) also copies.
- **Storage keys are one per event**, zero-padded to 12 digits (`event:000000000001`). Pages are KV range lists, so `read` is a keyed range scan, not a table scan.
- **Batch ceiling.** `rivetkit` 3.0.0 caps a KV batch at `MAX_BATCH_BYTES = 512 KiB` and a start payload at 16 MiB. One `Append` writes all its events and the state in one transaction; keep one append under roughly 400 KiB total payload (**unverified** that this is the binding limit for Domain's transaction path). Cloudflare SQLite-backed DOs limit a value to 2 MiB and an object to 10 GB. Put attachments in R2 and keep only references in events, as the spec already says.
- **Per-board growth** is unbounded; no compaction exists. The aggregate instance and the view instance each hold one copy, so a board with 10 M events at 1 KiB puts about 10 GB in each, at the Cloudflare per-object limit. Plan snapshotting or board rotation before that scale (**not designed here**).
- **Cloudflare creates one DO class per aggregate, view, policy, projection and stream**; Rivet multiplexes all of them onto one actor class (`BoardLog`) with instances named `BoardLogModel.BoardLogAggregate/<id>` and `BoardLogModel.BoardFeedView/<id>`. For this model, `alchemy plan` lists separate Cloudflare resources for the aggregate, the view, the view run, the backfill and the directory, and one `BoardLog` object on Rivet.

## Bun and Node

- Rivet pool nodes already run Bun: the node image is `FROM oven/bun:1` plus `bun add rivetkit@3.0.0` (`@alchemy.run/rivet/images/node/Dockerfile`), because rivetkit's native addon cannot be bundled. No Node runtime is needed on nodes.
- The deploy-time process (`alchemy`) ran under Bun 1.4.4 in this spike: `bun node_modules/alchemy/bin/alchemy.js plan ...` worked. Under Node 24.18 it fails with "Stripping types is currently unsupported for files under node_modules" unless `--import alchemy/bin/register-oxc.js` is given (the repo's `deploy:plan` script does this; the flag did not help for the spike's direct invocation).
- `@alchemy.run/rivet` depends on `@effect/platform-node`. It was imported and planned under Bun without error, so it loads. Whether it runs correctly at gateway runtime under Bun is **unverified**: nothing was deployed.
- The gateway as `Docker.Service` with `main` is bundled by Alchemy into an image whose default base is `oven/bun:1` ("must be able to run the bun runtime"), so the gateway runs Bun too.

## Open risks

1. Live-read transport on Rivet (WebSocket push vs 300 ms poll) not exercised on a real cluster.
2. 2x storage and the 512 KiB batch cap need a measured test with realistic board events.
3. The single-node Rivet control plane (`SwarmControlPlane`) is documented as "meant for development and tests"; it keeps recent writes only on its own disk, so losing the volume loses data. Production needs three or more instances or backups of the `RivetData` volume.
4. Parallel Rivet calls: relied on Domain's exclusive section; not stress-tested.
5. Beta versions: `@alchemy.run/*` is `2.0.0-beta.87`, `rivetkit` `3.0.0`. Pin exactly and re-run the spike test on every bump.
