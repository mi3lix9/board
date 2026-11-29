import { describe, expect, it } from "@effect/vitest";
import { boardContracts } from "@mighty-board/board/contracts";

import { rootCommand } from "../src/command.js";
import { commandCapabilities } from "../src/surfaces.js";

describe("command registration", () => {
  it("registers every capability by its name", () => {
    const names = rootCommand.subcommands.flatMap((group) =>
      group.commands.map((command) => command.name)
    );

    for (const capability of commandCapabilities) {
      expect(names).toContain(capability.contract.name);
    }

    expect(
      rootCommand.subcommands.flatMap((group) => group.commands)
    ).toHaveLength(commandCapabilities.length + 4);
  });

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
