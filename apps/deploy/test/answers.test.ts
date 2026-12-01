import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { Resolutions, emailDomain, resolveAnswers } from "../src/answers.js";
import type { PartialAnswers } from "../src/model.js";

const ReachArb = Schema.Literals(["domain", "cloudflare", "local"]);

const AdminArb = Schema.String.check(
  Schema.isPattern(/^[a-z]{1,6}@[a-z]{1,6}\.com$/u)
);

const HostArb = Schema.String.check(
  Schema.isPattern(/^[a-z]{1,6}\.example\.com$/u)
);

const Given = Schema.Struct({
  admin: Schema.optional(AdminArb),
  domain: Schema.optional(HostArb),
  google: Schema.optional(Schema.Boolean),
  googleDomain: Schema.optional(HostArb),
  reach: Schema.optional(ReachArb),
});

const needsDomain = (reach: string | undefined) =>
  reach === "domain" || reach === "cloudflare";

const googleDomainOf = (flags: PartialAnswers, remembered: PartialAnswers) =>
  Resolutions.$match(resolveAnswers(flags, remembered), {
    Asks: () => {},
    Complete: ({ answers }) => answers.googleDomain,
  });

it.prop(
  "each missing answer gives exactly one ask that names its flag",
  { flags: Given, saved: Given },
  ({ flags, saved }) => {
    const reach = flags.reach ?? saved.reach;

    const expected = [
      ...(reach === undefined ? ["reach"] : []),
      ...((flags.admin ?? saved.admin) === undefined ? ["admin"] : []),
      ...(needsDomain(reach) && (flags.domain ?? saved.domain) === undefined
        ? ["domain"]
        : []),
      ...(needsDomain(reach) && (flags.google ?? saved.google) !== true
        ? ["google"]
        : []),
    ];

    const asks = Resolutions.$match(resolveAnswers(flags, saved), {
      Asks: (found) => found.asks,
      Complete: () => [],
    });

    expect(asks.map((ask) => ask.field)).toEqual(expected);

    for (const ask of asks) {
      expect(ask.ask).toContain(`\`${ask.flag}`);
      expect(ask.flag).toBe(`--${ask.field}`);
    }
  }
);

it.prop(
  "a flag beats a saved answer, which beats nothing",
  { flags: Given, saved: Given },
  ({ flags, saved }) => {
    const resolution = resolveAnswers(flags, saved);

    if (Resolutions.$is("Asks")(resolution)) {
      return;
    }

    const { answers } = resolution;

    expect(answers.reach).toBe(flags.reach ?? saved.reach);
    expect(answers.admin).toBe(flags.admin ?? saved.admin);
    expect(answers.google).toBe(flags.google ?? saved.google ?? false);
    expect(answers.domain).toBe(
      needsDomain(answers.reach) ? (flags.domain ?? saved.domain) : undefined
    );
  }
);

it.prop(
  "the Google domain defaults to the admin's email domain",
  { admin: AdminArb, flagged: HostArb, saved: HostArb },
  ({ admin, flagged, saved }) => {
    const base: PartialAnswers = { admin, google: true, reach: "local" };

    expect(googleDomainOf(base, {})).toBe(emailDomain(admin));
    expect(googleDomainOf(base, { googleDomain: saved })).toBe(saved);
    expect(
      googleDomainOf(
        { ...base, googleDomain: flagged },
        { googleDomain: saved }
      )
    ).toBe(flagged);
  }
);
