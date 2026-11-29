import { Html, HtmlServer } from "@effect/ui/html";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { AppMessage, AppModelSchema } from "../src/client/app/model.ts";
import type { AppModel } from "../src/client/app/model.ts";
import type { BoardMode, Platform } from "../src/client/board-client.ts";
import { emptyView } from "../src/domain/board-view.ts";
import { SignInPage } from "../src/features/account.ts";
import { platformCallbackURL, safeNext } from "../src/lib/safe-next.ts";
import { AppRoute } from "../src/routes.ts";

const Segment = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,12}$/u));

const Name = Schema.String.check(Schema.isPattern(/^[A-Z][a-z]{1,10}$/u));

const ORIGIN = "https://board.example";

const SignInHarness = Html.component({
  message: AppMessage,
  model: AppModelSchema,
  name: "SignInHarness",
  props: AppModelSchema,
}).make({
  init: ($) => $.props,
  update: ($) => $.model,
  view: SignInPage,
});

const modelWith = (
  mode: BoardMode,
  platforms: readonly Platform[] | null,
  busy: string | null = null
): AppModel => ({
  catchUp: null,
  connection: "live",
  dialog: null,
  drafts: {},
  focus: 0,
  goodServiceOpen: false,
  help: false,
  lease: 900,
  leases: {},
  loadedHead: null,
  me: null,
  mode,
  noticeSerial: 0,
  notices: [],
  now: 0,
  pending: null,
  platforms,
  recent: [],
  route: AppRoute.SignIn({ search: {} }),
  signIn: {
    creating: false,
    email: "",
    error: null,
    name: "",
    password: "",
    platform: busy,
    submitting: false,
  },
  theme: "system",
  tokens: { created: null, error: null, list: [], loaded: false, name: "" },
  view: emptyView,
});

const render = (model: AppModel) =>
  // @effect-diagnostics-next-line experimentalApiUsage:off -- server rendering is the only way to read the real sign-in page's markup without a browser
  HtmlServer.renderToHtml(SignInHarness, model).pipe(
    Effect.map((rendered) => rendered.html)
  );

const count = (html: string, needle: string) => html.split(needle).length - 1;

const distinctPlatforms = (names: readonly string[]): readonly Platform[] =>
  [...new Set(names)].map((name) => ({ id: name.toLowerCase(), name }));

it.effect.prop(
  "the server's platforms render one Continue button each, above an or divider",
  { names: Schema.Array(Name) },
  ({ names }) =>
    Effect.gen(function* rendersPlatforms() {
      const platforms = distinctPlatforms(names);
      const html = yield* render(modelWith("remote", platforms));

      expect(count(html, "data-platform=")).toBe(platforms.length);
      expect(count(html, 'role="separator"')).toBe(
        platforms.length > 0 ? 1 : 0
      );

      for (const platform of platforms) {
        expect(html).toContain(`Continue with ${platform.name}`);
      }
    })
);

it.effect.prop(
  "the demo shows no platform buttons whatever the model holds",
  { names: Schema.Array(Name) },
  ({ names }) =>
    Effect.gen(function* demoHidesPlatforms() {
      const html = yield* render(modelWith("demo", distinctPlatforms(names)));

      expect(count(html, "data-platform=")).toBe(0);
      expect(count(html, 'role="separator"')).toBe(0);
    })
);

it.effect(
  "a platform sign-in in flight marks its button busy and disables the rest",
  () =>
    Effect.gen(function* busyPlatform() {
      const html = yield* render(
        modelWith(
          "remote",
          [
            { id: "jaicome", name: "Jaicome" },
            { id: "netzero", name: "Netzero" },
          ],
          "jaicome"
        )
      );

      expect(html).toContain("Opening Jaicome…");
      expect(count(html, 'aria-busy="true"')).toBe(1);
      expect(count(html, "disabled")).toBeGreaterThanOrEqual(3);
    })
);

it.effect("platforms not loaded yet render no divider", () =>
  Effect.gen(function* notLoaded() {
    const html = yield* render(modelWith("remote", null));

    expect(count(html, 'role="separator"')).toBe(0);
  })
);

it.prop(
  "a safe next path is carried to the callback on the board origin",
  { path: Segment, query: Segment },
  ({ path, query }) => {
    const next = `/${path}?q=${query}`;

    expect(platformCallbackURL(next, ORIGIN)).toBe(`${ORIGIN}${next}`);
  }
);

it.prop(
  "an unsafe or missing next sends the platform back to the board root",
  { value: Schema.UndefinedOr(Schema.String) },
  ({ value }) => {
    const callback = platformCallbackURL(value, ORIGIN);

    expect(new URL(callback).origin).toBe(ORIGIN);
    expect(callback).toBe(
      safeNext(value) === null ? `${ORIGIN}/` : `${ORIGIN}${safeNext(value)}`
    );
  }
);

it("refuses to forward an off-origin next", () => {
  expect(platformCallbackURL("//evil.example/x", ORIGIN)).toBe(`${ORIGIN}/`);
  expect(platformCallbackURL("https://evil.example", ORIGIN)).toBe(
    `${ORIGIN}/`
  );
});
