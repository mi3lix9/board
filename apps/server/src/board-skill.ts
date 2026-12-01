import { fileURLToPath } from "node:url";

import { Effect, FileSystem, Schema } from "effect";

export const BOARD_SKILL_URI = "skill://board";

export const BOARD_SKILL_FILES = [
  "SKILL.md",
  "references/waiting.md",
  "references/tasks.md",
  "references/integrations.md",
] as const;

export class BoardSkillUnreadable extends Schema.TaggedError<
  BoardSkillUnreadable,
  { readonly brand: unique symbol }
>()("BoardSkillUnreadable", { message: Schema.String }) {}

const skillDirectory = new URL("../../../skills/board/", import.meta.url);

export const loadBoardSkill = Effect.gen(function* loadSkill() {
  const fs = yield* FileSystem.FileSystem;

  const read = (file: string) =>
    fs.readFileString(fileURLToPath(new URL(file, skillDirectory))).pipe(
      Effect.map((text) => [file, text] as const),
      Effect.mapError(
        (cause) =>
          new BoardSkillUnreadable({
            message: `The board skill file ${file} could not be read from ${fileURLToPath(skillDirectory)}: ${cause.message}. Fix: run the server from a checkout that contains \`skills/board\`, or copy that directory into the image.`,
          })
      )
    );

  const entries = yield* Effect.all(BOARD_SKILL_FILES.map(read));

  return Object.fromEntries(entries);
});
