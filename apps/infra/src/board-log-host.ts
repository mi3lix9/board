import * as Cloudflare from "@alchemy.run/cloudflare";
import { BoardLogApi } from "@mighty-board/board-log-domain";
import { domainCloudflare } from "@mighty-board/board-log-domain/cloudflare";
import { Effect } from "effect";

export default class BoardLogHost extends Cloudflare.Worker<BoardLogHost>()(
  "BoardLogHost",
  { main: import.meta.url },
  Effect.gen(function* boardLogHostRuntime() {
    const api = yield* BoardLogApi;

    return { fetch: api.fetch };
  }).pipe(Effect.provide(domainCloudflare()))
) {}
