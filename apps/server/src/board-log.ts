import type { DatabaseTarget } from "@mighty-board/auth";
import { domain } from "@mighty-board/board-log-domain";
import { boardLogSql } from "@mighty-board/board-log-sql";
import { Effect, Layer } from "effect";

import { sqlClientLayer } from "./database.ts";

export const BOARD_LOG_KINDS = ["sql", "rivet"] as const;

export type BoardLogKind = (typeof BOARD_LOG_KINDS)[number];

export interface BoardLogSettings {
  readonly boardId: string;
  readonly database: DatabaseTarget;
  readonly kind: BoardLogKind;
}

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

export const boardLogLayer = ({
  boardId,
  database,
  kind,
}: BoardLogSettings) => {
  switch (kind) {
    case "sql": {
      return boardLogSql({ boardId }).pipe(
        Layer.provide(sqlClientLayer(database))
      );
    }

    case "rivet": {
      return rivetHost(boardId);
    }

    default: {
      return kind satisfies never;
    }
  }
};
