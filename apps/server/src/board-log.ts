import { BoardLog } from "@mighty-board/board";
import { domain, domainInMemory } from "@mighty-board/board-log-domain";
import { Layer } from "effect";

export const boardLogLayer = (kind: "domain" | "memory", boardId = "default") =>
  kind === "memory"
    ? BoardLog.memory
    : domain({ boardId }).pipe(Layer.provide(domainInMemory()));
