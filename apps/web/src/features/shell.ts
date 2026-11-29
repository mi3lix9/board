import { Match } from "effect";

import { channelOf, meOf, showsNeeds } from "../client/app/derive.ts";
import { AppMessage } from "../client/app/model.ts";
import type { AppModel } from "../client/app/model.ts";
import { counts as countsOf } from "../domain/board-selectors.ts";
import { routeIs, AppRoute, threadOf } from "../routes.ts";
import { SignInPage, TokensView } from "./account.ts";
import {
  ActivityView,
  ChannelView,
  ChannelsView,
  CountsRow,
  NeedsView,
} from "./centre.ts";
import { HelpDialog, ReasonDialog } from "./dialogs.ts";
import { navHref } from "./parts.ts";
import type { H } from "./parts.ts";
import { Rail } from "./rail.ts";
import { TasksView } from "./tasks.ts";
import { ThreadPane } from "./thread.ts";

const titles = (model: AppModel): readonly [string, string] =>
  AppRoute.match(model.route, {
    Activity: () =>
      ["activity", "every event across every channel, newest first"] as const,
    Channel: (current) =>
      [`#${current.params["*"]}`, "threads, newest activity first"] as const,
    Channels: () => ["channels", "each channel as a status line"] as const,
    Home: () =>
      showsNeeds(model)
        ? ([
            "needs you",
            "what an agent can't finish without a person",
          ] as const)
        : (["activity", "nothing needs you right now"] as const),
    Needs: () =>
      ["needs you", "what an agent can't finish without a person"] as const,
    NotFound: () => ["not found", ""] as const,
    SignIn: () => ["sign in", ""] as const,
    Tasks: () =>
      [
        "tasks",
        "the queue as a departures board, soonest lease first",
      ] as const,
    Tokens: () =>
      [
        "settings · api tokens",
        "tokens for apps and agents that act as you",
      ] as const,
  });

const LiveBadge = (h: H, model: AppModel) => {
  const seq = model.view.head.toLocaleString("en").replaceAll(",", " ");

  const text = Match.value(model.connection).pipe(
    Match.when("live", () => `live · seq ${seq}`),
    Match.when("connecting", () => "connecting…"),
    Match.when("reconnecting", () => `reconnecting · resumes from seq ${seq}`),
    Match.when("paused", () => `paused · seq ${seq}`),
    Match.exhaustive
  );

  return h.span
    .class("live", model.connection)
    .attrs({ "aria-live": "polite", role: "status" })
    .children(
      h.span
        .class("dot", model.connection !== "live" && "ring")
        .attrs({ "aria-hidden": "true" }),
      text
    );
};

const Legend = (h: H) =>
  h.div
    .class("legend")
    .attrs({ "aria-label": "Legend" })
    .children(
      h.span("▲ blocked"),
      h.span("✕ failed"),
      h.span("▶ claimed (lease running)"),
      h.span("○ ready"),
      h.span("◌ waiting on another task"),
      h.span("✓ completed · ⊘ canceled"),
      h.span("■ agent (owner badge) · ● person · ◌ platform user")
    );

const Tabs = (h: H, model: AppModel, needs: number, inPlay: number) => {
  const tab = (
    label: string,
    target: string,
    value: string,
    current: boolean
  ) =>
    h.a
      .class(current && "current")
      .attrs({ "aria-current": current ? "page" : undefined, href: target })
      .children(h.b(value), label);

  return h.nav
    .class("tabs")
    .attrs({ "aria-label": "Views" })
    .children(
      tab(
        "needs you",
        navHref.needs,
        String(needs),
        routeIs(model.route, "Needs") || routeIs(model.route, "Home")
      ),
      tab(
        "tasks",
        navHref.tasks,
        String(inPlay),
        routeIs(model.route, "Tasks")
      ),
      tab(
        "channels",
        navHref.channels,
        String(Object.keys(model.view.channels).length),
        routeIs(model.route, "Channels") || routeIs(model.route, "Channel")
      ),
      tab("activity", navHref.activity, "◉", routeIs(model.route, "Activity"))
    );
};

const Toasts = (h: H, model: AppModel) =>
  h.div
    .class("toasts")
    .attrs({
      "aria-live": "assertive",
      role: "region",
      "aria-label": "Notifications",
    })
    .children(
      ...model.notices.map((item) =>
        h.div
          .key(String(item.id))
          .class("toast", item.tone)
          .attrs({ role: item.tone === "error" ? "alert" : "status" })
          .children(
            h.span(item.text),
            h.button
              .attrs({ "aria-label": "Dismiss", type: "button" })
              .on("click", AppMessage.ClickedDismissNotice({ id: item.id }))
              .children("×")
          )
      )
    );

export const view = (h: H, model: AppModel) => {
  if (routeIs(model.route, "SignIn")) {
    return h.div(SignInPage(h, model), Toasts(h, model));
  }

  const me = meOf(model);
  const counts = countsOf(model.view, me, model.now);
  const [title, desc] = titles(model);
  const thread = threadOf(model.route);
  const channel = channelOf(model.route);

  const centre = AppRoute.match(model.route, {
    Activity: () => ActivityView(h, model),
    Channel: (current) =>
      ChannelView(h, model, current.params["*"], thread !== undefined),
    Channels: () => ChannelsView(h, model),
    Home: () =>
      showsNeeds(model) ? NeedsView(h, model, me) : ActivityView(h, model),
    Needs: () => NeedsView(h, model, me),
    NotFound: () =>
      h.div
        .class("empty")
        .children(
          h.b("Nothing lives at this address."),
          h.a.attrs({ href: navHref.activity }).children("Back to activity")
        ),
    SignIn: () => null,
    Tasks: (current) =>
      TasksView(h, model, me, current.search.state, current.search.channel),
    Tokens: () => TokensView(h, model),
  });

  return h.div.children(
    h.div.class("app", thread !== undefined && "has-pane").children(
      Rail(h, model, counts, channel, me),
      h.main
        .class("main")
        .attrs({ "aria-label": title })
        .children(
          h.div
            .class("bar")
            .children(
              h.h1(title),
              h.span.class("desc muted").children(desc),
              h.span
                .class("kbd")
                .children(
                  h.kbd("j"),
                  h.kbd("k"),
                  " move · ",
                  h.kbd("↵"),
                  " open · ",
                  h.kbd("?"),
                  " keys"
                ),
              LiveBadge(h, model)
            ),
          model.connection === "paused" &&
            h.div
              .class("banner")
              .attrs({ role: "alert" })
              .children(
                "Live updates paused. Retrying every 30 s.",
                h.button
                  .class("btn sm")
                  .attrs({ type: "button" })
                  .on("click", AppMessage.ClickedRetryLive())
                  .children("Retry")
              ),
          CountsRow(h, model, counts),
          h.div
            .class("scroll")
            .children(
              model.loadedHead === null && model.connection !== "paused"
                ? h.p
                    .class("loading")
                    .attrs({ role: "status" })
                    .children("Loading the board…")
                : centre
            ),
          Legend(h)
        ),
      thread !== undefined && ThreadPane(h, model, thread, me)
    ),
    Tabs(h, model, counts.needsYou, counts.inPlay),
    Toasts(h, model),
    ReasonDialog(h, model),
    HelpDialog(h, model)
  );
};
