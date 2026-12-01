import * as Cloudflare from "@alchemy.run/cloudflare";

export const mightyBoardStateStoreName =
  "alchemy-state-store-mighty-board-state-store";

export const mightyBoardState = (state = Cloudflare.state) =>
  state({ workerName: mightyBoardStateStoreName });
