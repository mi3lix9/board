import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { decideSignup, parseOwners, signupPolicyOf } from "../src/signup.js";

const Local = Schema.String.check(Schema.isPattern(/^[a-z]{3,8}$/u));

const Mode = Schema.Literals(["closed", "invite", "open"]);

const verified = (email: string) => ({ email, emailVerified: true });

const unverified = (email: string) => ({ email, emailVerified: false });

it.prop(
  "a stranger is admitted only under open sign-up, once people exist",
  { local: Local, mode: Mode },
  ({ local, mode }) => {
    const policy = signupPolicyOf({ mode, owners: "boss@example.com" });

    const decision = decideSignup(
      policy,
      verified(`${local}@stranger.test`),
      3
    );

    expect(decision.allowed).toBe(mode === "open");
  }
);

it.prop(
  "an invited email is admitted under invite and refused under closed",
  { local: Local },
  ({ local }) => {
    const email = `${local}@invited.test`;

    const input = {
      invites: ` ${email.toUpperCase()} `,
      owners: "boss@example.com",
    };

    expect(
      decideSignup(
        signupPolicyOf({ ...input, mode: "invite" }),
        verified(email),
        2
      ).allowed
    ).toBe(true);
    expect(
      decideSignup(
        signupPolicyOf({ ...input, mode: "closed" }),
        verified(email),
        2
      ).allowed
    ).toBe(false);
  }
);

it.prop(
  "a configured owner email is admitted in every mode, in any case",
  { mode: Mode },
  ({ mode }) => {
    const policy = signupPolicyOf({ mode, owners: "Boss@Example.com" });

    expect(decideSignup(policy, verified("boss@example.COM"), 5).allowed).toBe(
      true
    );
  }
);

it.prop(
  "a listed owner or invited email is refused until it is verified, in every mode but open",
  { local: Local, mode: Mode },
  ({ local, mode }) => {
    const email = `${local}@listed.test`;

    const policy = signupPolicyOf({
      invites: email,
      mode,
      owners: `${email},boss@example.com`,
    });

    const unverifiedDecision = decideSignup(policy, unverified(email), 4);

    expect(unverifiedDecision.allowed).toBe(mode === "open");
    expect(decideSignup(policy, verified(email), 4).allowed).toBe(true);

    if (!unverifiedDecision.allowed) {
      expect(unverifiedDecision.reason).toContain("verified");
    }
  }
);

it.prop(
  "with no owners configured only the very first person is admitted when not open",
  { existing: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })) },
  ({ existing }) => {
    const policy = signupPolicyOf({ mode: "closed" });

    expect(
      decideSignup(policy, unverified("first@example.com"), existing).allowed
    ).toBe(existing === 0);
  }
);

it("never bootstraps when owners are configured", () => {
  const policy = signupPolicyOf({ mode: "closed", owners: "user:abc" });

  expect(decideSignup(policy, verified("first@example.com"), 0).allowed).toBe(
    false
  );
});

it("splits owners into principal ids and emails", () => {
  expect(parseOwners("user:a, Boss@X.com ,*,")).toEqual({
    emails: ["boss@x.com"],
    ids: ["user:a", "*"],
  });
});
