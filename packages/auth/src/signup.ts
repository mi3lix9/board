import { Config } from "effect";

export const SIGNUP_MODES = ["closed", "invite", "open"] as const;

export type SignupMode = (typeof SIGNUP_MODES)[number];

export interface OwnerList {
  readonly emails: readonly string[];
  readonly ids: readonly string[];
}

export interface SignupPolicy {
  readonly bootstrap: boolean;
  readonly invites: readonly string[];
  readonly mode: SignupMode;
  readonly ownerEmails: readonly string[];
}

export const parseList = (raw: string): readonly string[] =>
  raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const parseOwners = (raw: string): OwnerList => {
  const entries = parseList(raw);

  return {
    emails: entries
      .filter((entry) => entry.includes("@"))
      .map((entry) => normalizeEmail(entry)),
    ids: entries.filter((entry) => !entry.includes("@")),
  };
};

export const openSignup: SignupPolicy = {
  bootstrap: false,
  invites: [],
  mode: "open",
  ownerEmails: [],
};

export const signupPolicyOf = (input: {
  readonly invites?: string;
  readonly mode: SignupMode;
  readonly owners?: string;
}): SignupPolicy => {
  const owners = parseOwners(input.owners ?? "");

  return {
    bootstrap: owners.emails.length === 0 && owners.ids.length === 0,
    invites: parseList(input.invites ?? "").map((entry) =>
      normalizeEmail(entry)
    ),
    mode: input.mode,
    ownerEmails: owners.emails,
  };
};

export const signupConfig = (defaultMode: SignupMode) =>
  Config.all({
    invites: Config.String("AUTH_INVITES").pipe(Config.withDefault("")),
    mode: Config.Literals(SIGNUP_MODES, "AUTH_SIGNUP").pipe(
      Config.withDefault(defaultMode)
    ),
    owners: Config.String("BOARD_OWNERS").pipe(Config.withDefault("")),
  }).pipe(Config.map(signupPolicyOf));

export type SignupDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export interface Candidate {
  readonly email: string;
  readonly emailVerified: boolean;
}

const listed = (policy: SignupPolicy, email: string) =>
  policy.ownerEmails.includes(email) ||
  (policy.mode === "invite" && policy.invites.includes(email));

export const decideSignup = (
  policy: SignupPolicy,
  candidate: Candidate,
  existingPeople: number
): SignupDecision => {
  const normalized = normalizeEmail(candidate.email);

  if (policy.bootstrap && existingPeople === 0) {
    return { allowed: true };
  }

  if (listed(policy, normalized)) {
    if (candidate.emailVerified) {
      return { allowed: true };
    }

    if (policy.mode !== "open") {
      return {
        allowed: false,
        reason: `${normalized} is named by the operator but is not a verified email. Anyone could register an address they do not own, so a listed email only counts once the provider has verified it. Fix: sign in with GitHub using that address, or have the operator list your principal id (\`user:<id>\`) in \`BOARD_OWNERS\` instead.`,
      };
    }
  }

  if (policy.mode === "open") {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: `Sign-up is ${policy.mode} for ${normalized}. Only people the operator named can create an account. Fix: ask the operator to list your email in \`BOARD_OWNERS\`${policy.mode === "invite" ? " or `AUTH_INVITES`" : ""} and sign in with GitHub, or set \`AUTH_SIGNUP=open\`.`,
  };
};
