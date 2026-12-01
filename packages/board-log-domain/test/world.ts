import { Board } from "@mighty-board/board";
import { Clock, Layer } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { domain } from "../src/adapter.ts";
import { domainInMemory } from "../src/hosting.ts";

const liveClock = Layer.succeed(Clock.Clock, Clock.Clock.defaultValue());

export const logLayer = (boardId: string) =>
  Layer.provideMerge(
    domain({ boardId }),
    Layer.merge(domainInMemory(), liveClock)
  );

export const boardOnDomain = (boardId: string) =>
  Board.layer({}).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        logLayer(boardId),
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto
      )
    )
  );
