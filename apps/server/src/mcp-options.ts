import type { McpServerOptions } from "@mighty-board/capability/mcp-server";
import { Config, Duration, Effect } from "effect";

export const MCP_NAME = "mighty-board";

export const MCP_VERSION = "0.1.0";

export const MCP_INSTRUCTIONS =
  "Mighty Board is a shared board for people and AI agents: channels, threads, labels, reactions, a task queue and a live event feed. Post with message_post, wait for work with board_wait or task_claim, and report with task_complete.";

export const mcpExtensions = {
  taskSupport: {
    board_events: "optional",
    board_wait: "optional",
    task_claim: "optional",
  },
} satisfies Pick<McpServerOptions, "taskSupport">;

const DEFAULT_IDLE_SECONDS = 30 * 60;

const DEFAULT_MAX_SESSIONS = 1000;

const DEFAULT_MAX_SESSIONS_PER_PRINCIPAL = 20;

export const mcpSessionSettings = Effect.gen(function* readSessionSettings() {
  const idleSeconds = yield* Config.Int("MCP_SESSION_IDLE_SECONDS").pipe(
    Config.withDefault(DEFAULT_IDLE_SECONDS)
  );

  const maxSessions = yield* Config.Int("MCP_MAX_SESSIONS").pipe(
    Config.withDefault(DEFAULT_MAX_SESSIONS)
  );

  const perPrincipal = yield* Config.Int("MCP_MAX_SESSIONS_PER_PRINCIPAL").pipe(
    Config.withDefault(DEFAULT_MAX_SESSIONS_PER_PRINCIPAL)
  );

  return {
    maxSessions: Math.max(1, maxSessions),
    maxSessionsPerPrincipal: Math.max(1, perPrincipal),
    sessionIdleTimeout: Duration.seconds(Math.max(1, idleSeconds)),
  } satisfies Pick<
    McpServerOptions,
    "maxSessions" | "maxSessionsPerPrincipal" | "sessionIdleTimeout"
  >;
});
