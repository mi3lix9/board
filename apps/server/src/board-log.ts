import { BoardLog } from "@mighty-board/board";
import { Effect, Layer, Schema } from "effect";

export class BoardLogUnavailable extends Schema.TaggedError<
  BoardLogUnavailable,
  { readonly brand: unique symbol }
>()("BoardLogUnavailable", { message: Schema.String }) {}

export const boardLogLayer = (kind: "domain" | "memory") =>
  kind === "memory"
    ? BoardLog.memory
    : Layer.effect(
        BoardLog,
        Effect.fail(
          new BoardLogUnavailable({
            message:
              "BOARD_LOG=domain has no adapter in this build. The Domain-backed BoardLog arrives in a later slice. Fix: unset `BOARD_LOG` or set it to `memory`.",
          })
        )
      );
