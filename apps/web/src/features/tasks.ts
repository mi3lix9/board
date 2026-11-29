import type { Actor } from "@mighty-board/board";

import { AppMessage, BoardAction } from "../client/app/model.ts";
import type { AppModel, BoardActionValue } from "../client/app/model.ts";
import {
  actorName,
  leaseText,
  sameActor,
  taskBoard,
  taskRef,
  titleOf,
} from "../domain/board-selectors.ts";
import type { TaskRow } from "../domain/board-selectors.ts";
import type { TaskFilter } from "../routes.ts";
import { AppRoute, href } from "../routes.ts";
import { Empty, Section, StateChip, Who, ago, threadHref } from "./parts.ts";
import type { H } from "./parts.ts";

const RowAction = (h: H, model: AppModel, row: TaskRow, me: Actor) => {
  const { task } = row;

  const button = (label: string, action: BoardActionValue, primary = false) =>
    h.button
      .class("btn sm", primary && "primary")
      .attrs({ type: "button" })
      .on("click", AppMessage.ClickedAction({ action }))
      .children(label);

  if (task.state === "blocked") {
    return button("Unblock", BoardAction.Unblock({ id: task.id }), true);
  }

  if (task.state === "failed") {
    return button("Reopen", BoardAction.Reopen({ id: task.id }));
  }

  if (task.state === "ready") {
    return button(
      "Claim",
      BoardAction.Claim({ id: task.id, lease: model.lease })
    );
  }

  if (task.state === "claimed" && task.claim !== null) {
    if (sameActor(task.claim.actor, me)) {
      return button("Complete", BoardAction.Complete({ id: task.id }), true);
    }

    return (row.msLeft ?? 0) < 60_000
      ? button(
          "Take over",
          BoardAction.Claim({
            from: task.owner,
            id: task.id,
            lease: model.lease,
          })
        )
      : null;
  }

  return null;
};

const Clock = (h: H, model: AppModel, row: TaskRow) => {
  if (row.msLeft !== null) {
    return leaseText(row.msLeft);
  }

  return ago(model.now, row.message.at);
};

const Table = (
  h: H,
  model: AppModel,
  rows: readonly TaskRow[],
  me: Actor,
  clockLabel: string,
  offset: number
) =>
  h.table.class("dep-table").children(
    h.thead(
      h.tr(
        h.th.attrs({ scope: "col" }).children("state"),
        h.th.class("hide-phone").attrs({ scope: "col" }).children("ref"),
        h.th.attrs({ scope: "col" }).children("task"),
        h.th.class("hide-phone").attrs({ scope: "col" }).children("channel"),
        h.th
          .class("hide-phone")
          .attrs({ scope: "col" })
          .children("holder · owner"),
        h.th.attrs({ scope: "col" }).children(clockLabel),
        h.th
          .attrs({ scope: "col" })
          .children(h.span.class("sr-only").children("action"))
      )
    ),
    h.tbody.children(
      ...rows.map((row, index) =>
        h.tr
          .key(row.task.id)
          .class(
            "dep",
            model.focus === offset + index && "focused",
            row.msLeft !== null && row.msLeft <= 0 && "expired",
            row.msLeft !== null &&
              row.msLeft > 0 &&
              row.msLeft < 60_000 &&
              "hurry"
          )
          .children(
            h.td(StateChip(h, row.task.state)),
            h.td.class("hide-phone muted").children(taskRef(row.task.id)),
            h.td
              .class("what")
              .children(
                h.a
                  .attrs({ href: threadHref(model, row.task.id) })
                  .children(titleOf(row.message)),
                row.task.state === "blocked" &&
                  h.div.class("note").children(row.task.blocked?.reason ?? ""),
                row.task.state === "failed" &&
                  h.div.class("note").children(row.task.reason ?? "")
              ),
            h.td.class("hide-phone muted").children(`#${row.message.channel}`),
            h.td
              .class("hide-phone")
              .children(
                row.task.claim === null
                  ? h.span.class("muted").children(row.task.owner)
                  : Who(h, row.task.claim.actor)
              ),
            h.td
              .class(row.msLeft === null ? "muted" : "clock")
              .attrs({
                "aria-label": row.msLeft === null ? "age" : "lease left",
              })
              .children(Clock(h, model, row)),
            h.td(RowAction(h, model, row, me))
          )
      )
    )
  );

const filters: readonly (typeof TaskFilter.Type | undefined)[] = [
  undefined,
  "open",
  "blocked",
  "claimed",
  "ready",
  "waiting",
  "failed",
  "completed",
  "canceled",
];

export const TasksView = (
  h: H,
  model: AppModel,
  me: Actor,
  state: typeof TaskFilter.Type | undefined,
  channel: string | undefined
) => {
  const board = taskBoard(model.view, me, model.now, channel);

  const keep = (rows: readonly TaskRow[]) =>
    state === undefined || state === "open"
      ? rows.filter(
          (row) =>
            state === undefined ||
            !["completed", "canceled", "failed"].includes(row.task.state)
        )
      : rows.filter((row) => row.task.state === state);

  const needs = keep(board.needsYou);
  const inPlay = keep(board.inPlay);
  const ready = keep(board.ready);
  const waiting = keep(board.waiting);
  const landed = keep(board.landed);

  const total =
    needs.length +
    inPlay.length +
    ready.length +
    waiting.length +
    landed.length;

  return h.div.children(
    h.div
      .class("chead")
      .attrs({ "aria-label": "Filter by state", role: "group" })
      .children(
        ...filters.map((filter) =>
          h.a
            .key(filter ?? "all")
            .class("chip", filter === state && "font-bold text-foreground")
            .attrs({
              "aria-current": filter === state ? "page" : undefined,
              href: href(
                AppRoute.Tasks({ search: { channel, state: filter } })
              ),
            })
            .children(filter ?? "all")
        ),
        channel !== undefined && h.span.class("chip").children(`#${channel}`),
        h.label
          .class(
            "ml-auto flex items-center gap-2 text-xs text-muted-foreground"
          )
          .children(
            "lease s",
            h.input
              .class(
                "w-16 rounded border border-rule-strong bg-background px-1.5 py-0.5 text-foreground"
              )
              .attrs({
                "aria-label": "Lease length in seconds for Claim",
                inputmode: "numeric",
                max: "3600",
                min: "30",
                type: "number",
              })
              .value(String(model.lease))
              .on("change", ({ value }) => AppMessage.ChangedLease({ value }))
          )
      ),
    total === 0 &&
      Empty(
        h,
        "No tasks match.",
        `${board.ready.length} ready, ${board.inPlay.length} in play.`
      ),
    needs.length > 0 &&
      h.div
        .class("sect needs-rule")
        .attrs({ role: "heading", "aria-level": "2" })
        .children(`needs you · ${needs.length}`),
    needs.length > 0 && Table(h, model, needs, me, "age", 0),
    inPlay.length > 0 &&
      Section(h, `in play · ${inPlay.length} · soonest lease first`),
    inPlay.length > 0 && Table(h, model, inPlay, me, "lease", needs.length),
    inPlay.length === 0 &&
      (state === undefined || state === "open" || state === "claimed") &&
      Empty(
        h,
        "No claims running.",
        `${board.ready.length} ready${board.ready[0] === undefined ? "" : `, oldest ${ago(model.now, board.ready[0].message.at)}`}.`
      ),
    ready.length > 0 && Section(h, `ready · ${ready.length} · oldest first`),
    ready.length > 0 &&
      Table(h, model, ready, me, "waited", needs.length + inPlay.length),
    waiting.length > 0 &&
      Section(h, `waiting on another task · ${waiting.length}`),
    waiting.length > 0 &&
      Table(
        h,
        model,
        waiting,
        me,
        "age",
        needs.length + inPlay.length + ready.length
      ),
    landed.length > 0 && Section(h, `landed · ${landed.length}`),
    landed.length > 0 &&
      Table(
        h,
        model,
        landed,
        me,
        "age",
        needs.length + inPlay.length + ready.length + waiting.length
      ),
    h.p
      .class("note")
      .children(
        `Claims take a ${model.lease}s lease. Holder: `,
        actorName(me),
        "."
      )
  );
};
