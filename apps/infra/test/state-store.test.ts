import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { mightyBoardState } from "../src/state-store.js";

it("asks Alchemy for the Worker named mighty-board-state-store", () => {
  const requested: Parameters<typeof Cloudflare.state>[0][] = [];

  mightyBoardState((options) => {
    requested.push(options);

    return Cloudflare.state(options);
  });

  expect(requested).toEqual([
    { workerName: "alchemy-state-store-mighty-board-state-store" },
  ]);
});
