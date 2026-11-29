import { describe, expect, it } from "@effect/vitest";
import { boardContracts } from "@mighty-board/board/contracts";

import { rootCommand } from "../src/command.js";

describe("command registration", () => {
  it("registers every board operation under the board group", () => {
    const board = rootCommand.subcommands
      .flatMap((group) => group.commands)
      .find((command) => command.name === "board");

    const names = board?.subcommands.flatMap((group) =>
      group.commands.map((command) => command.name)
    );

    expect(names?.toSorted()).toEqual(
      boardContracts.map((contract) => contract.name).toSorted()
    );
  });
});
