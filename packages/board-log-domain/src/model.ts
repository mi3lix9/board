/* oxlint-disable max-classes-per-file -- a Domain model declares its events, commands, aggregate, view and Api as classes that reference each other */
import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export const BoardId = Schema.String.pipe(Schema.brand("BoardId"));

export const EncodedEvent = Schema.Record(Schema.String, Schema.Json);

export class BoardEventAppended extends Domain.Event("BoardEventAppended", {
  event: EncodedEvent,
}) {}

export class HeadMismatch extends Domain.Rejection("HeadMismatch", {
  head: Schema.Natural,
}) {}

export class Append extends Domain.Command(
  "Append",
  {
    target: BoardId,
    input: {
      expectedHead: Schema.Natural,
      events: Schema.Array(EncodedEvent),
    },
    events: [BoardEventAppended],
    rejects: [HeadMismatch],
    reply: { head: Schema.Natural },
  },
  { description: "Append events to the board log if its head is expectedHead." }
) {}

export class BoardLogAggregate extends Domain.Aggregate("BoardLog", {
  id: BoardId,
  state: Schema.Struct({ head: Schema.Natural }),
  initial: { head: 0 },
  commands: [Append],
  decide: {
    Append: (state, command) =>
      command.expectedHead === state.head
        ? command.events.map((event) => new BoardEventAppended({ event }))
        : new HeadMismatch({ head: state.head }),
  },
  evolve: {
    BoardEventAppended: (state) => ({ head: state.head + 1 }),
  },
  reply: {
    Append: (state) => ({ head: state.head }),
  },
}) {}

export class BoardFeed extends Domain.View(
  "BoardFeed",
  {
    from: [BoardLogAggregate],
    key: BoardLogAggregate,
    state: Schema.Struct({ head: Schema.Natural }),
    initial: { head: 0 },
    events: [BoardEventAppended],
    emit: {
      BoardEventAppended: (event) => event,
    },
    evolve: {
      BoardEventAppended: (state) => ({ head: state.head + 1 }),
    },
  },
  { description: "Head and ordered events of one board log." }
) {}

export class BoardLogModel extends Domain.Model("BoardLogModel", {
  aggregates: [BoardLogAggregate],
  views: [BoardFeed],
}) {}

export class BoardLogApi extends Domain.Api(
  "BoardLogApi",
  {
    model: BoardLogModel,
    commands: ["Append"],
    views: ["BoardFeed"],
    streams: [],
    queries: [],
  },
  { description: "Append to and read one board's event log." }
) {}
