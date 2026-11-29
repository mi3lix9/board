import { BoardLog } from "@mighty-board/board";
import { domain, domainInMemory } from "@mighty-board/board-log-domain";
import { Effect, Layer, Schema } from "effect";

export const BOARD_LOG_KINDS = [
  "memory",
  "domain",
  "rivet",
  "cloudflare",
] as const;

export type BoardLogKind = (typeof BOARD_LOG_KINDS)[number];

export class BoardLogUnavailable extends Schema.TaggedError<
  BoardLogUnavailable,
  { readonly brand: unique symbol }
>()("BoardLogUnavailable", { message: Schema.String }) {}

export interface BoardLogSettings {
  readonly boardId: string;
  readonly kind: BoardLogKind;
}

const domainOn = (
  boardId: string,
  host: Layer.Layer<Layer.Success<ReturnType<typeof domainInMemory>>>
) => Layer.provide(domain({ boardId }), host);

const rivetHost = (boardId: string) =>
  Layer.unwrap(
    Effect.promise(
      () => import("@mighty-board/board-log-domain/rivet-client")
    ).pipe(
      Effect.map(({ domainRivetClient }) => {
        Reflect.set(globalThis, "__ALCHEMY_RUNTIME__", true);

        return domain({ boardId }).pipe(
          Layer.provide(domainRivetClient(process.env))
        );
      })
    )
  );

const cloudflareRefusal = Layer.effect(
  BoardLog,
  Effect.fail(
    new BoardLogUnavailable({
      message:
        "BOARD_LOG=cloudflare needs Durable Object bindings that only a Cloudflare Worker has, and the board gateway does not run on Workers yet. The Bun server cannot reach them. Fix: set `BOARD_LOG` to `rivet`, `domain` or `memory`, or read `docs/deploy.md` for the Cloudflare gap.",
    })
  )
);

export const boardLogLayer = ({ boardId, kind }: BoardLogSettings) => {
  switch (kind) {
    case "memory": {
      return BoardLog.memory;
    }

    case "domain": {
      return domainOn(boardId, domainInMemory());
    }

    case "rivet": {
      return rivetHost(boardId);
    }

    case "cloudflare": {
      return cloudflareRefusal;
    }

    default: {
      return kind satisfies never;
    }
  }
};
