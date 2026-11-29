import type { Actor, BoardEvent } from "@mighty-board/board";
import { constUndefined } from "effect/Function";

import {
  feedRow,
  needsYou,
  taskBoard,
  threadsIn,
} from "../../domain/board-selectors.ts";
import type { FeedRow } from "../../domain/board-selectors.ts";
import type { BoardView } from "../../domain/board-view.ts";
import { routeIs, AppRoute } from "../../routes.ts";
import type { AppRouteValue } from "../../routes.ts";
import type { AppModel } from "./model.ts";

export const guest: Actor = { principal: "guest" };

export const meOf = (model: AppModel): Actor => model.me ?? guest;

export const feedRows = (
  view: BoardView,
  recent: readonly BoardEvent[],
  channel?: string
): readonly FeedRow[] =>
  recent.flatMap((event) => {
    const row = feedRow(view, event);

    return row === null || (channel !== undefined && row.channel !== channel)
      ? []
      : [row];
  });

export const channelOf = (route: AppRouteValue): string | undefined =>
  AppRoute.match(route, {
    Activity: constUndefined,
    Channel: (current) => current.params["*"],
    Channels: constUndefined,
    Home: constUndefined,
    Needs: constUndefined,
    NotFound: constUndefined,
    SignIn: constUndefined,
    Tasks: (current) => current.search.channel,
    Tokens: constUndefined,
  });

export const showsNeeds = (model: AppModel): boolean =>
  routeIs(model.route, "Needs") ||
  (routeIs(model.route, "Home") &&
    needsYou(model.view, meOf(model)).length > 0);

export const rowThreads = (model: AppModel): readonly string[] => {
  const me = meOf(model);

  const feed = () =>
    feedRows(model.view, model.recent).flatMap((row) =>
      row.threadId === null ? [] : [row.threadId]
    );

  return AppRoute.match(model.route, {
    Activity: feed,
    Channel: (current) =>
      threadsIn(model.view, current.params["*"]).map((row) => row.root.id),
    Channels: () => [],
    Home: () =>
      showsNeeds(model)
        ? [...needsYou(model.view, me).map((item) => item.threadId), ...feed()]
        : feed(),
    Needs: () => [
      ...needsYou(model.view, me).map((item) => item.threadId),
      ...feed(),
    ],
    NotFound: () => [],
    SignIn: () => [],
    Tasks: (current) => {
      const board = taskBoard(
        model.view,
        me,
        model.now,
        current.search.channel
      );

      return [
        ...board.needsYou,
        ...board.inPlay,
        ...board.ready,
        ...board.waiting,
        ...board.landed,
      ].map((row) => row.task.id);
    },
    Tokens: () => [],
  });
};
