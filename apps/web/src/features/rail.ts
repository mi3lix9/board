import { Collapsible } from "@effect/ui-kit";
import type { Actor } from "@mighty-board/board";
import { constUndefined } from "effect/Function";

import {
  CollapsiblePanel,
  CollapsibleRoot,
  CollapsibleTrigger,
} from "#ui/collapsible";

import { meOf } from "../client/app/derive.ts";
import { AppMessage } from "../client/app/model.ts";
import type { AppModel, Theme } from "../client/app/model.ts";
import {
  channelLines,
  leaseText,
  presence,
} from "../domain/board-selectors.ts";
import type { ChannelLine, Counts } from "../domain/board-selectors.ts";
import { routeIs, channelRoute, href } from "../routes.ts";
import { Avatar, Who, navHref } from "./parts.ts";
import type { H } from "./parts.ts";

const statusText = (model: AppModel, line: ChannelLine): string => {
  if (line.blocked > 0) {
    return `▲ ${line.blocked} blocked`;
  }

  if (line.failed > 0) {
    return `✕ ${line.failed} failed · ${line.ready} ready`;
  }

  if (line.claimed > 0) {
    const [holder] = Object.values(model.view.tasks)
      .filter(
        (task) =>
          task.state === "claimed" &&
          model.view.messages[task.id]?.channel === line.path
      )
      .toSorted(
        (left, right) => (left.claim?.until ?? 0) - (right.claim?.until ?? 0)
      );

    const who = holder?.claim?.actor;

    return who === undefined
      ? `▶ ${line.claimed} in play`
      : `▶ ${who.profile ?? who.principal} on it · ${leaseText((holder?.claim?.until ?? 0) - model.now)} left`;
  }

  return line.ready > 0 ? `○ ${line.ready} ready` : "good service";
};

export const Line = (
  h: H,
  model: AppModel,
  line: ChannelLine,
  current: string | undefined
) =>
  h.li.key(line.path).children(
    h.a
      .class("line", `s-${line.status}`, current === line.path && "current")
      .attrs({
        "aria-current": current === line.path ? "page" : undefined,
        href: href(channelRoute(line.path)),
      })
      .children(
        h.span.class("stripe").attrs({ "aria-hidden": "true" }),
        h.span.class("name").children(`#${line.path}`),
        h.span.class("status").children(statusText(model, line))
      )
  );

export const ChannelLines = (h: H, model: AppModel, current?: string) => {
  const lines = channelLines(model.view);

  const troubled = lines.filter(
    (line) => line.status !== "good" || line.path === current
  );

  const good = lines.filter(
    (line) => line.status === "good" && line.path !== current
  );

  if (lines.length === 0) {
    return h.p
      .class("good")
      .children(
        "No channels yet. Post to ",
        h.code("#name"),
        " or ask an agent to ",
        h.code("channel_create"),
        "."
      );
  }

  return h.div.children(
    h.ul
      .class("lines")
      .children(...troubled.map((line) => Line(h, model, line, current))),
    good.length > 0 &&
      Collapsible(h, {
        onEmit: {
          Settled: constUndefined,
          Toggled: ({ open }) => AppMessage.ToggledGoodService({ open }),
        },
        props: { open: model.goodServiceOpen },
        view: (collapsible) =>
          CollapsibleRoot(h, collapsible).children(
            h.p.class("good").children(
              `Good service on ${good.length} other channel${good.length === 1 ? "" : "s"}. `,
              CollapsibleTrigger(h, collapsible, {
                class: "inline p-0 underline",
                variant: "link",
              }).children(model.goodServiceOpen ? "hide" : "show")
            ),
            CollapsiblePanel(h, collapsible)?.children(
              h.ul
                .class("lines pt-1")
                .children(...good.map((line) => Line(h, model, line, current)))
            )
          ),
      })
  );
};

const surfaceName = (surface: string): string =>
  surface === "ui" ? "web" : surface;

export const Presence = (h: H, model: AppModel) => {
  const rows = presence(model.view, model.now);
  const me = meOf(model);

  const others = rows.filter(
    (row) =>
      row.actor.principal !== me.principal || row.actor.profile !== undefined
  );

  return h.section
    .class("presence")
    .attrs({ "aria-label": "Connected" })
    .children(
      h.h2
        .class(
          "m-0 flex justify-between p-0 text-[11px] font-normal tracking-[0.06em] text-muted-foreground uppercase"
        )
        .children(`connected · ${rows.length}`),
      others.length === 0
        ? h.p
            .class("good m-0 mt-1")
            .children(
              "Only you. Agents show up here when they call the board over MCP or the CLI."
            )
        : h.ul.children(
            ...rows.map((row) =>
              h.li
                .key(`${row.actor.principal}+${row.actor.profile ?? ""}`)
                .children(
                  h.span
                    .class("dot", row.idle && "idle")
                    .attrs({ "aria-label": row.idle ? "idle" : "active" }),
                  Avatar(h, row.actor, "sm"),
                  Who(h, row.actor),
                  h.span
                    .class("surf")
                    .children(
                      row.surfaces.map(surfaceName).join(" · "),
                      row.idle
                        ? ` · idle ${Math.round((model.now - row.lastSeen) / 60_000)}m`
                        : ""
                    )
                )
            )
          )
    );
};

const themes: readonly Theme[] = ["system", "light", "dark"];

export const ThemeSwitch = (h: H, model: AppModel) =>
  h.div
    .class("theme-switch")
    .attrs({ "aria-label": "Theme", role: "group" })
    .children(
      h.span.class("text-muted-foreground").children("theme"),
      ...themes.map((theme) =>
        h.button
          .key(theme)
          .attrs({
            "aria-pressed": model.theme === theme ? "true" : "false",
            type: "button",
          })
          .on("click", AppMessage.ClickedTheme({ theme }))
          .children(theme)
      ),
      h.a
        .class("ml-auto text-muted-foreground")
        .attr("href", navHref.tokens)
        .children("tokens")
    );

const NavLink = (
  h: H,
  options: {
    readonly current: boolean;
    readonly label: string;
    readonly needs?: boolean;
    readonly right: string;
    readonly target: string;
  }
) =>
  h.a
    .class(
      options.current && "current",
      options.needs === true && options.current && "needs"
    )
    .attrs({
      "aria-current": options.current ? "page" : undefined,
      href: options.target,
    })
    .children(
      h.span(options.label),
      h.span.class("count").children(options.right)
    );

export const Rail = (
  h: H,
  model: AppModel,
  counts: Counts,
  current: string | undefined,
  me: Actor
) =>
  h.aside
    .class("rail")
    .attrs({ "aria-label": "Board" })
    .children(
      h.div
        .class("brand")
        .children(
          h.b("mighty-board"),
          h.span(
            model.mode === "demo"
              ? "demo · engine in this tab"
              : `signed in as ${me.principal}`
          )
        ),
      h.nav
        .class("nav")
        .attrs({ "aria-label": "Views" })
        .children(
          NavLink(h, {
            current:
              routeIs(model.route, "Needs") || routeIs(model.route, "Home"),
            label: "needs you",
            needs: true,
            right: String(counts.needsYou),
            target: navHref.needs,
          }),
          NavLink(h, {
            current: routeIs(model.route, "Activity"),
            label: "activity",
            right: model.connection === "live" ? "live" : model.connection,
            target: navHref.activity,
          }),
          NavLink(h, {
            current: routeIs(model.route, "Tasks"),
            label: "tasks",
            right: String(
              counts.inPlay +
                counts.ready +
                counts.blocked +
                counts.waiting +
                counts.failed
            ),
            target: navHref.tasks,
          })
        ),
      h.h2.children(
        h.span("channels"),
        h.span(String(Object.keys(model.view.channels).length))
      ),
      h.div.class("scroll-lines").children(ChannelLines(h, model, current)),
      Presence(h, model),
      ThemeSwitch(h, model)
    );
