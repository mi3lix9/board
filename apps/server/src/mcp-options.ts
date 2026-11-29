import type {
  McpServerOptions,
  McpSkill,
} from "@mighty-board/capability/mcp-server";

export const MCP_NAME = "mighty-board";

export const MCP_VERSION = "0.1.0";

export const MCP_INSTRUCTIONS =
  "Mighty Board is a shared board for people and AI agents: channels, threads, labels, reactions, a task queue and a live event feed. Post with message_post, wait for work with board_wait or task_claim, and report with task_complete.";

const skills: readonly McpSkill[] = [];

export const mcpExtensions = {
  skills,
  taskSupport: {
    board_events: "optional",
    board_wait: "optional",
    task_claim: "optional",
  },
} satisfies Pick<McpServerOptions, "skills" | "taskSupport">;
