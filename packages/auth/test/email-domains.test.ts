import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { GOOGLE_ISSUER, emailRefusal, profileOf } from "../src/platforms.js";
import type { PlatformSettings } from "../src/platforms.js";

const Label = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]{0,9}$/u));

const Local = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9.]{0,9}$/u));

const platformWith = (
  domains: readonly string[],
  issuer = "https://id.example"
): PlatformSettings => ({
  audience: undefined,
  clientId: "board",
  clientSecret: undefined,
  domains,
  id: "company",
  issuer,
  name: "Company",
  signup: "policy",
  trustEmail: true,
});

it.prop(
  "a platform without domains refuses nobody",
  { label: Label, local: Local, verified: Schema.Boolean },
  ({ label, local, verified }) => {
    expect(
      emailRefusal(platformWith([]), {
        email: `${local}@${label}.test`,
        emailVerified: verified,
        hd: undefined,
      })
    ).toBeUndefined();
  }
);

it.prop(
  "a verified email in a listed domain is admitted, in any case",
  { label: Label, local: Local },
  ({ label, local }) => {
    expect(
      emailRefusal(platformWith([`${label}.test`]), {
        email: `${local.toUpperCase()}@${label.toUpperCase()}.test`,
        emailVerified: true,
        hd: undefined,
      })
    ).toBeUndefined();
  }
);

it.prop(
  "an email outside the listed domains is refused, subdomains included",
  { label: Label, local: Local, other: Label },
  ({ label, local, other }) => {
    const platform = platformWith([`${label}.test`]);

    for (const domain of [`${other}x.test`, `${other}.${label}.test`]) {
      expect(
        emailRefusal(platform, {
          email: `${local}@${domain}`,
          emailVerified: true,
          hd: undefined,
        })
      ).toMatch(new RegExp(`${domain}.+Fix: .+\``, "su"));
    }
  }
);

it.prop(
  "an unverified email is refused even in a listed domain",
  { label: Label, local: Local },
  ({ label, local }) => {
    expect(
      emailRefusal(platformWith([`${label}.test`]), {
        email: `${local}@${label}.test`,
        emailVerified: false,
        hd: undefined,
      })
    ).toContain("verified");
  }
);

it.prop(
  "Google also needs the hosted domain to be listed",
  { label: Label, local: Local, other: Label },
  ({ label, local, other }) => {
    const platform = platformWith([`${label}.test`], GOOGLE_ISSUER);
    const email = `${local}@${label}.test`;
    const person = { email, emailVerified: true };

    expect(emailRefusal(platform, { ...person, hd: undefined })).toContain(
      "Google Workspace"
    );
    expect(
      emailRefusal(platform, { ...person, hd: `${other}x.test` })
    ).toContain("Google Workspace");
    expect(
      emailRefusal(platform, { ...person, hd: `${label}.test` })
    ).toBeUndefined();
  }
);

it.effect.prop(
  "a trusted platform keeps a verified email and falls back to the stand-in address otherwise",
  {
    label: Label,
    local: Local,
    verified: Schema.Union([
      Schema.Boolean,
      Schema.Literals(["true", "false", "TRUE", "yes", ""]),
      Schema.Null,
      Schema.Finite,
    ]),
  },
  ({ label, local, verified }) =>
    Effect.gen(function* trustedProfile() {
      const profile = yield* profileOf(platformWith([]), {
        email: `${local.toUpperCase()}@${label}.test`,
        email_verified: verified,
        sub: `sub-${local}`,
      });

      expect([profile.email, profile.emailVerified]).toEqual(
        verified === true || verified === "true"
          ? [`${local}@${label}.test`, true]
          : [expect.stringMatching(/@company\.platform\.invalid$/u), false]
      );
    })
);
