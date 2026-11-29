import type { Actor } from "@mighty-board/board";

export const ada: Actor = { principal: "ada" };

export const sam: Actor = { principal: "sam" };

export const claude: Actor = { principal: "ada", profile: "claude" };

export const codex: Actor = { principal: "sam", profile: "codex" };

export const fixer: Actor = { principal: "ada", profile: "fixer" };

export const maya: Actor = { principal: "slack", profile: "maya" };

export const octo: Actor = { principal: "github", profile: "octo-reviewer" };

export const agents: readonly Actor[] = [claude, codex, fixer];
