import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Alchemy from "alchemy";
import { Effect, Layer } from "effect";

import BoardLogHost from "../src/board-log-host.ts";
import { mightyBoardState } from "../src/state-store.ts";

export default Alchemy.Stack(
  "MightyBoardCloudflare",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    state: mightyBoardState(),
  },
  Effect.gen(function* cloudflareStack() {
    const host = yield* BoardLogHost;
    const attachments = yield* Cloudflare.R2.Bucket("Attachments");

    return { attachmentsBucket: attachments.bucketName, boardLogUrl: host.url };
  })
);
