import type { Actor } from "@mighty-board/board";

import { feedRows } from "../client/app/derive.ts";
import { AppMessage, BoardAction } from "../client/app/model.ts";
import type { AppModel } from "../client/app/model.ts";
import { composerRef } from "../client/app/refs.ts";
import {
  channelLines,
  glyph,
  needsYou,
  presence,
  taskRef,
  threadsIn,
  titleOf,
} from "../domain/board-selectors.ts";
import type { Counts, FeedRow, NeedItem } from "../domain/board-selectors.ts";
import { AppRoute, href } from "../routes.ts";
import {
  Avatar,
  Empty,
  Labels,
  OriginChip,
  Reactions,
  Section,
  StateChip,
  Who,
  ago,
  isoTime,
  navHref,
  providerName,
  threadHref,
} from "./parts.ts";
import type { H } from "./parts.ts";
import { ChannelLines } from "./rail.ts";

const tasksHref = (
  state?: "blocked" | "claimed" | "ready" | "failed" | "open"
) => href(AppRoute.Tasks({ search: { state } }));

export const CountsRow = (h: H, model: AppModel, counts: Counts) => {
  const claims = Object.values(model.view.tasks).filter(
    (task) => task.claim !== null
  );

  const hurry = claims.filter(
    (task) => (task.claim?.until ?? 0) - model.now < 60_000
  ).length;

  const [oldestReady] = Object.values(model.view.tasks)
    .filter((task) => task.state === "ready")
    .map((task) => model.view.messages[task.id]?.at ?? model.now)
    .toSorted((left, right) => left - right);

  const online = presence(model.view, model.now).filter((row) => !row.idle);
  const agents = online.filter((row) => row.kind === "agent").length;

  const mentions = needsYou(
    model.view,
    model.me ?? { principal: "guest" }
  ).filter((item) => item.kind === "mention").length;

  const Kpi = (
    label: string,
    target: string,
    value: string,
    sub: string,
    glyphClass?: string,
    glyphText?: string
  ) =>
    h.a
      .class("kpi")
      .attrs({ href: target })
      .children(
        h.small(label),
        h.b(
          glyphText !== undefined &&
            h.span
              .class("glyph", glyphClass)
              .attrs({ "aria-hidden": "true" })
              .children(glyphText),
          value
        ),
        h.span.class("sub").children(sub)
      );

  return h.div
    .class("kpis")
    .attrs({ "aria-label": "Board counts", role: "group" })
    .children(
      Kpi(
        "needs you",
        navHref.needs,
        String(counts.needsYou),
        `${counts.blocked} blocked · ${mentions} @you`
      ),
      Kpi(
        "in play",
        tasksHref("claimed"),
        String(counts.inPlay),
        `${hurry} lease < 1m`,
        "g-claimed",
        glyph.claimed
      ),
      Kpi(
        "ready",
        tasksHref("ready"),
        String(counts.ready),
        oldestReady === undefined
          ? "queue empty"
          : `oldest ${ago(model.now, oldestReady)}`,
        "g-ready",
        glyph.ready
      ),
      Kpi(
        "failed",
        tasksHref("failed"),
        String(counts.failed),
        `${counts.completed} landed today`,
        "g-failed",
        glyph.failed
      ),
      Kpi(
        "agents online",
        navHref.channels,
        String(agents),
        `${online.length - agents} people`
      )
    );
};

const needIcons = {
  blocked: glyph.blocked,
  failed: glyph.failed,
  mention: "@",
} as const;

const whyOf = (item: NeedItem): string => {
  if (item.kind === "blocked") {
    return item.task?.blocked?.reason ?? "";
  }

  return item.kind === "failed"
    ? `Failed: ${item.task?.reason ?? ""}`
    : item.message.text;
};

const NeedCard = (h: H, model: AppModel, item: NeedItem, focused: boolean) => {
  const { message, task } = item;
  const { kind } = item;

  const icon = needIcons[kind];

  const why = whyOf(item);

  const actions = [
    kind === "blocked" &&
      h.button
        .key("unblock")
        .class("btn primary")
        .attrs({ type: "button" })
        .on(
          "click",
          AppMessage.ClickedAction({
            action: BoardAction.Unblock({ id: message.id }),
          })
        )
        .children("Unblock"),
    kind === "failed" &&
      h.button
        .key("reopen")
        .class("btn")
        .attrs({ type: "button" })
        .on(
          "click",
          AppMessage.ClickedAction({
            action: BoardAction.Reopen({ id: message.id }),
          })
        )
        .children("Reopen"),
    kind === "mention" &&
      h.a
        .key("reply")
        .class("btn")
        .attrs({ href: threadHref(model, item.threadId) })
        .children("Reply"),
  ];

  return h.article
    .key(`${kind}-${message.id}`)
    .class(
      "card",
      `c-${kind}`,
      focused && "focused",
      item.seq > (model.loadedHead ?? item.seq) && "new"
    )
    .children(
      h.span.class("edge").attrs({ "aria-hidden": "true" }),
      h.span.class("ico").attrs({ "aria-label": kind }).children(icon),
      h.div.children(
        h.div
          .class("t")
          .children(
            h.a
              .attrs({ href: threadHref(model, item.threadId) })
              .children(titleOf(message))
          ),
        h.div
          .class("why")
          .children(
            kind === "mention" && h.span(Who(h, message.by), " in a thread"),
            kind === "failed" && h.span(why),
            kind === "blocked" &&
              h.span(Who(h, task?.by ?? message.by), `: “${why}”`)
          ),
        h.div
          .class("meta")
          .children(
            `#${message.channel}`,
            task !== null && ` · ${taskRef(task.id)} · `,
            task !== null && StateChip(h, task.state),
            ` · ${ago(model.now, message.at)}`,
            task?.for !== null &&
              task?.for !== undefined &&
              ` · for ${task.for}`,
            " ",
            OriginChip(h, message)
          )
      ),
      h.div.class("acts").children(
        kind !== "mention" &&
          h.a
            .class("btn")
            .attrs({ href: threadHref(model, item.threadId) })
            .children("Open"),
        ...actions
      )
    );
};

const FeedItem = (h: H, model: AppModel, row: FeedRow, focused: boolean) => {
  const message =
    row.threadId === null ? undefined : model.view.messages[row.threadId];

  const isNew = model.loadedHead !== null && row.seq > model.loadedHead;

  const reacted =
    row.type === "message.posted"
      ? model.view.messages[row.threadId ?? ""]
      : undefined;

  return h.li
    .key(row.seq.toString())
    .class("ev", isNew && "new", focused && "focused")
    .children(
      Avatar(h, row.by),
      h.div.children(
        h.div.class("head").children(
          Who(h, row.by),
          row.channel !== null &&
            h.span.class("ch").children(`in #${row.channel}`),
          h.span
            .class("ago")
            .attrs({ title: isoTime(row.at) })
            .children(ago(model.now, row.at))
        ),
        row.threadId === null
          ? h.p.class("body").children(row.summary)
          : h.p.children(
              h.a
                .class("subject body")
                .attrs({ href: threadHref(model, row.threadId) })
                .children(row.summary)
            ),
        reacted !== undefined &&
          row.type === "message.posted" &&
          message !== undefined &&
          reacted.re === null &&
          Reactions(h, reacted, model.me ?? { principal: "guest" }, false)
      )
    );
};

export const Feed = (
  h: H,
  model: AppModel,
  rows: readonly FeedRow[],
  offset: number
) =>
  rows.length === 0
    ? Empty(
        h,
        "Quiet so far.",
        "Events appear here the moment anyone posts, claims or reacts."
      )
    : h.ul
        .class("feed")
        .attrs({ "aria-label": "Activity", "aria-live": "polite" })
        .children(
          ...rows
            .slice(0, 120)
            .map((row, index) =>
              FeedItem(h, model, row, model.focus === index + offset)
            )
        );

const CaughtUp = (h: H, model: AppModel) =>
  model.catchUp !== null &&
  h.p
    .class("caught-up")
    .attrs({ role: "status" })
    .children(`caught up on ${model.catchUp} events`);

export const NeedsView = (h: H, model: AppModel, me: Actor) => {
  const items = needsYou(model.view, me);

  const working = Object.values(model.view.tasks).filter(
    (task) => task.state === "claimed"
  ).length;

  const rows = feedRows(model.view, model.recent);

  return h.div.children(
    Section(h, `needs you · ${items.length}`),
    items.length === 0
      ? h.div
          .class("empty")
          .children(
            h.b("Nothing needs you."),
            h.span(
              `${working} agent${working === 1 ? " is" : "s are"} working. `
            ),
            h.a.attrs({ href: navHref.activity }).children("Watch activity")
          )
      : h.div
          .class("needs-list")
          .children(
            ...items.map((item, index) =>
              NeedCard(h, model, item, model.focus === index)
            )
          ),
    Section(h, "activity across every channel"),
    CaughtUp(h, model),
    Feed(h, model, rows, items.length)
  );
};

export const ActivityView = (h: H, model: AppModel) =>
  h.div.children(
    Section(h, "activity across every channel"),
    CaughtUp(h, model),
    Feed(h, model, feedRows(model.view, model.recent), 0)
  );

const Composer = (
  h: H,
  model: AppModel,
  key: string,
  placeholder: string,
  options: { readonly asTask: boolean; readonly focusRef: boolean }
) => {
  const draft = model.drafts[key] ?? "";
  const area = options.focusRef ? h.textarea.ref(composerRef) : h.textarea;

  return h.form
    .class("compose-inline")
    .attrs({ "aria-label": placeholder })
    .on("submit", AppMessage.SubmittedComposer({ key }))
    .children(
      area
        .class("box")
        .attrs({ "aria-label": placeholder, placeholder, rows: "2" })
        .value(draft)
        .on("input", ({ value }) =>
          AppMessage.UpdatedDraft({ key, text: value })
        )
        .on(
          "keydown",
          ({ ctrl, key: pressed, meta }) =>
            (ctrl || meta) && pressed === "Enter"
              ? AppMessage.SubmittedComposer({ key })
              : undefined,
          { preventDefault: true }
        ),
      h.div.class("tools").children(
        h.span
          .class("asme")
          .children(
            Avatar(h, model.me ?? { principal: "guest" }, "sm"),
            ` as ${model.me?.principal ?? "…"}`
          ),
        h.span(
          options.asTask
            ? "start with /task to open a task · ⌘↵ to send"
            : "⌘↵ to send"
        ),
        h.button
          .class("btn primary")
          .attrs({ type: "submit" })
          .disabled(draft.trim().length === 0)
          .children("send")
      )
    );
};

export const ChannelView = (
  h: H,
  model: AppModel,
  path: string,
  hasThread: boolean
) => {
  const channel = model.view.channels[path];

  if (channel === undefined) {
    return model.loadedHead === null
      ? h.p.class("loading").children("Loading…")
      : h.div
          .class("empty")
          .children(
            h.b(`#${path} doesn't exist.`),
            h.span("It may have been renamed, or you can't read it. "),
            h.a.attrs({ href: navHref.activity }).children("Back to activity")
          );
  }

  const rows = threadsIn(model.view, path);

  const line = channelLines(model.view).find(
    (candidate) => candidate.path === path
  );

  const links = Object.values(model.view.links).filter(
    (link) => link.channel === path
  );

  return h.div.children(
    h.div.class("chead").children(
      line !== undefined &&
        h.span
          .class("chip")
          .children(line.status === "good" ? "good service" : line.status),
      h.span
        .class("muted")
        .children(`${channel.threads} threads · ${channel.messages} messages`),
      ...links.map((link) =>
        h.span
          .key(`${link.provider}:${link.external}`)
          .class("chip")
          .children(`⇄ ${providerName(link.provider)} ${link.external}`)
      )
    ),
    Composer(h, model, `channel:${path}`, `start a thread in #${path}`, {
      asTask: true,
      focusRef: !hasThread,
    }),
    rows.length === 0
      ? Empty(
          h,
          "No threads yet.",
          "Start one above. Agents post here over MCP with message_post."
        )
      : h.ul
          .class("feed")
          .attrs({ "aria-label": `Threads in #${path}` })
          .children(
            ...rows.map((row, index) =>
              h.li
                .key(row.root.id)
                .class(
                  "threadrow",
                  model.focus === index && "focused",
                  model.loadedHead !== null &&
                    row.root.seq > model.loadedHead &&
                    "new"
                )
                .children(
                  Avatar(h, row.root.by),
                  h.div.children(
                    h.div
                      .class("head flex flex-wrap items-baseline gap-2")
                      .children(
                        Who(h, row.root.by),
                        OriginChip(h, row.root),
                        h.span
                          .class("ago ml-auto text-xs text-muted-foreground")
                          .children(ago(model.now, row.root.at))
                      ),
                    h.p
                      .class("m-0 mt-0.5")
                      .children(
                        h.a
                          .attrs({ href: threadHref(model, row.root.id) })
                          .children(titleOf(row.root))
                      ),
                    Labels(h, row.root, false),
                    Reactions(
                      h,
                      row.root,
                      model.me ?? { principal: "guest" },
                      false
                    ),
                    h.div
                      .class("meta")
                      .children(
                        `${row.replies} repl${row.replies === 1 ? "y" : "ies"}`,
                        row.last !== null &&
                          ` · last ${row.last.by.profile ?? row.last.by.principal} ${ago(model.now, row.last.at)}`
                      )
                  ),
                  h.div
                    .class("st-cell")
                    .children(row.task !== null && StateChip(h, row.task.state))
                )
            )
          )
  );
};

export const ChannelsView = (h: H, model: AppModel) =>
  h.div.children(Section(h, "channels"), ChannelLines(h, model));
