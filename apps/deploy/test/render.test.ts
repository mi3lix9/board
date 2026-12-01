import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import type { Answers } from "../src/model.js";
import {
  composeProfiles,
  inactiveServices,
  missingSecrets,
  publicUrl,
  renderEnv,
  renderSecretsEnv,
} from "../src/render.js";

const Reach = Schema.Literals(["domain", "cloudflare", "local"]);

const Admin = Schema.String.check(
  Schema.isPattern(/^[a-z]{1,6}@[a-z]{1,6}\.com$/u)
);

const Host = Schema.String.check(
  Schema.isPattern(/^[a-z]{1,6}\.example\.com$/u)
);

const Token = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9'$#"\\ _-]{1,24}$/u)
);

const answersFor = (
  reach: Answers["reach"],
  domain: string,
  admin: string,
  extra: Partial<Answers> = {}
): Answers => ({
  admin,
  domain: reach === "local" ? undefined : domain,
  google: false,
  reach,
  ...extra,
});

it.prop(
  "PUBLIC_URL, BOARD_DOMAIN and who may sign up follow the reach and Google",
  {
    admin: Admin,
    domain: Host,
    google: Schema.Boolean,
    invites: Schema.Literals(["", "  ", "guest@example.com"]),
    reach: Reach,
  },
  ({ admin, domain, google, invites, reach }) => {
    const env = renderEnv(
      answersFor(reach, domain, admin, { google }),
      invites
    );

    const firstPersonOwns = reach === "local" && !google;
    const invited = invites.trim() !== "";
    expect(env.PUBLIC_URL).toBe(
      reach === "local" ? "http://localhost:4100" : `https://${domain}`
    );
    expect(env.BOARD_DOMAIN).toBe(reach === "local" ? "" : domain);
    const policy = invited ? "invite" : "closed";

    expect(env.AUTH_SIGNUP).toBe(firstPersonOwns ? "open" : policy);
    expect(env.BOARD_OWNERS).toBe(firstPersonOwns ? "" : admin);
  }
);

it.prop(
  "COMPOSE_PROFILES names the reach and adds backup only when nightly is on",
  { admin: Admin, domain: Host, nightly: Schema.Boolean, reach: Reach },
  ({ admin, domain, nightly, reach }) => {
    const profiles = composeProfiles(
      answersFor(reach, domain, admin, { nightlyBackups: nightly })
    )
      .split(",")
      .filter((name) => name !== "");

    expect(profiles).toEqual([
      ...(reach === "local" ? [] : [reach]),
      ...(nightly ? ["backup"] : []),
    ]);
    expect(publicUrl(answersFor(reach, domain, admin))).toBe(
      renderEnv(answersFor(reach, domain, admin)).PUBLIC_URL
    );
  }
);

it.prop(
  "AUTH_PLATFORMS carries the Google client, domain and trust flags and survives quoting",
  {
    admin: Admin,
    clientId: Token,
    clientSecret: Token,
    googleDomain: Schema.optional(Host),
  },
  ({ admin, clientId, clientSecret, googleDomain }) => {
    const answers = answersFor("local", "unused.example.com", admin, {
      google: true,
      googleDomain,
    });

    const rendered = renderSecretsEnv(answers, {
      "google-client-id": clientId,
      "google-client-secret": clientSecret,
    });

    expect(rendered.tunnel).toBe("");
    expect(
      rendered.server.split("\n").filter((line) => line !== "")
    ).toHaveLength(1);
    const line = rendered.server.trimEnd();
    expect(line.startsWith("AUTH_PLATFORMS='")).toBe(true);
    expect(line.endsWith("'")).toBe(true);
    const body = line.slice("AUTH_PLATFORMS='".length, -1);
    expect(body).not.toContain("'");
    expect(JSON.parse(body)).toEqual([
      {
        clientId,
        clientSecret,
        domains: googleDomain === undefined ? [] : [googleDomain],
        id: "google",
        issuer: "https://accounts.google.com",
        name: "Google",
        signup: googleDomain === undefined ? "policy" : "open",
        trustEmail: true,
      },
    ]);
  }
);

it.prop(
  "TUNNEL_TOKEN reaches only the tunnel file, only for cloudflare, and Google settings only with --google",
  { admin: Admin, domain: Host, reach: Reach, token: Token },
  ({ admin, domain, reach, token }) => {
    const rendered = renderSecretsEnv(answersFor(reach, domain, admin), {
      "cloudflare-tunnel-token": token,
      "google-client-id": "id",
      "google-client-secret": "secret",
    });

    expect(rendered.tunnel.includes("TUNNEL_TOKEN=")).toBe(
      reach === "cloudflare"
    );
    expect(rendered.server.includes("TUNNEL_TOKEN=")).toBe(false);
    expect(`${rendered.server}${rendered.tunnel}`).not.toContain(
      "AUTH_PLATFORMS="
    );
  }
);

it.prop(
  "missing secrets are exactly the ones the answers need",
  { admin: Admin, domain: Host, google: Schema.Boolean, reach: Reach },
  ({ admin, domain, google, reach }) => {
    const missing = missingSecrets(
      answersFor(reach, domain, admin, { google }),
      {}
    );

    expect([...missing].toSorted()).toEqual(
      [
        ...(google ? ["google-client-id", "google-client-secret"] : []),
        ...(reach === "cloudflare" ? ["cloudflare-tunnel-token"] : []),
      ].toSorted()
    );
  }
);

it.prop(
  "setup removes exactly the profile services the answers do not use",
  { admin: Admin, domain: Host, nightly: Schema.Boolean, reach: Reach },
  ({ admin, domain, nightly, reach }) => {
    const removed = inactiveServices(
      answersFor(reach, domain, admin, { nightlyBackups: nightly })
    ).map(({ service }) => service);

    expect(removed.includes("caddy")).toBe(reach !== "domain");
    expect(removed.includes("cloudflared")).toBe(reach !== "cloudflare");
    expect(removed.includes("backup")).toBe(!nightly);
    expect(removed).not.toContain("server");
    expect(removed).not.toContain("postgres");
  }
);
