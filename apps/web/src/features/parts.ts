import type { Html } from "@effect/ui/html";
import { reservedPrefix } from "@mighty-board/board";
import type { Actor, TaskStateName } from "@mighty-board/board";
import { DateTime } from "effect";

import { AppMessage, BoardAction } from "../client/app/model.ts";
import type { AppMessageValue, AppModel } from "../client/app/model.ts";
import {
  actorKind,
  actorName,
  glyph,
  originOf,
  sameActor,
} from "../domain/board-selectors.ts";
import type { MessageV } from "../domain/board-view.ts";
import { AppRoute, href, withThread } from "../routes.ts";

export type H = Html.H<AppMessageValue>;

export const Avatar = (h: H, actor: Actor, size: "sm" | "md" = "md") => {
  const kind = actorKind(actor);
  const initial = actorName(actor).slice(0, 1).toUpperCase();

  return h.span
    .class("av", kind, size === "sm" && "sm")
    .attrs({ "aria-hidden": "true" })
    .children(initial, kind === "agent" && h.i(actor.principal.slice(0, 1)));
};

export const Who = (h: H, actor: Actor) =>
  h.span
    .class("who")
    .attrs({ "data-kind": actorKind(actor) })
    .children(
      actorName(actor),
      actor.profile !== undefined &&
        h.span.class("via").children(` via ${actor.principal}`)
    );

const stateClass = (state: TaskStateName): string =>
  state === "completed" || state === "canceled" ? "done" : state;

export const StateChip = (h: H, state: TaskStateName) =>
  h.span.class("st", stateClass(state)).children(`${glyph[state]} ${state}`);

export const ago = (now: number, at: number): string => {
  const seconds = Math.max(0, Math.round((now - at) / 1000));

  if (seconds < 45) {
    return "now";
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};

const providerNames = new Map([
  ["github", "GitHub"],
  ["linear", "Linear"],
  ["slack", "Slack"],
  ["telegram", "Telegram"],
]);

export const providerName = (provider: string): string =>
  providerNames.get(provider) ?? provider;

export const OriginChip = (h: H, message: MessageV) => {
  const origin = originOf(message);

  return origin === null
    ? null
    : h.span
        .class("chip", "origin")
        .attrs({ title: `Synced with ${providerName(origin)}` })
        .children(`⇄ ${providerName(origin)}`);
};

export const threadHref = (model: AppModel, id: string): string =>
  href(withThread(model.route, id));

export const Labels = (h: H, message: MessageV, removable: boolean) => {
  const entries = Object.entries(message.labels).filter(
    ([key]) => key !== "board.task"
  );

  return entries.length === 0
    ? null
    : h.div.class("labels").children(
        ...entries.map(([key, value]) =>
          h.span
            .key(key)
            .class("chip")
            .children(
              `${key}=${value}`,
              removable &&
                !key.startsWith(reservedPrefix) &&
                h.button
                  .class(
                    "ml-1 cursor-pointer border-0 bg-transparent p-0 text-muted-foreground"
                  )
                  .attrs({
                    "aria-label": `Remove label ${key}`,
                    type: "button",
                  })
                  .on(
                    "click",
                    AppMessage.ClickedAction({
                      action: BoardAction.Unlabel({ id: message.id, key }),
                    })
                  )
                  .children("×")
            )
        )
      );
};

const quick = ["👍", "👀", "🚀", "✅"] as const;

export const Reactions = (
  h: H,
  message: MessageV,
  me: Actor,
  withPicker: boolean
) => {
  const mine = (emoji: string) =>
    message.reactions.some(
      (reaction) =>
        reaction.emoji === emoji &&
        reaction.actors.some((actor) => sameActor(actor, me))
    );

  const shown = message.reactions.map((reaction) => reaction.emoji);

  if (shown.length === 0 && !withPicker) {
    return null;
  }

  return h.div.class("reacts").children(
    ...message.reactions.map((reaction) =>
      h.button
        .key(reaction.emoji)
        .attrs({
          "aria-label": `${reaction.emoji} ${reaction.actors.length}, ${mine(reaction.emoji) ? "remove yours" : "add yours"}`,
          "aria-pressed": mine(reaction.emoji) ? "true" : "false",
          title: reaction.actors.map((actor) => actorName(actor)).join(", "),
          type: "button",
        })
        .on(
          "click",
          AppMessage.ClickedAction({
            action: BoardAction.React({
              emoji: reaction.emoji,
              id: message.id,
              remove: mine(reaction.emoji),
            }),
          })
        )
        .children(`${reaction.emoji} ${reaction.actors.length}`)
    ),
    ...(withPicker
      ? quick.flatMap((emoji) =>
          shown.includes(emoji)
            ? []
            : [
                h.button
                  .key(`add-${emoji}`)
                  .class("add")
                  .attrs({ "aria-label": `React ${emoji}`, type: "button" })
                  .on(
                    "click",
                    AppMessage.ClickedAction({
                      action: BoardAction.React({
                        emoji,
                        id: message.id,
                        remove: false,
                      }),
                    })
                  )
                  .children(`+${emoji}`),
              ]
        )
      : [])
  );
};

export const Section = (h: H, title: string) =>
  h.div
    .class("sect")
    .attrs({ role: "heading", "aria-level": "2" })
    .children(title);

export const Empty = (h: H, title: string, body: string) =>
  h.div.class("empty").children(h.b(title), h.span(body));

export const navHref = {
  activity: href(AppRoute.Activity({ search: {} })),
  channels: href(AppRoute.Channels({ search: {} })),
  needs: href(AppRoute.Needs({ search: {} })),
  tasks: href(AppRoute.Tasks({ search: {} })),
  tokens: href(AppRoute.Tokens()),
};

export const isoTime = (at: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(at));
