import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  isAcceptableRedirect,
  isLoopbackHttpRedirect,
} from "../src/loopback.js";

const Port = Schema.Int.check(
  Schema.isBetween({ maximum: 65_535, minimum: 1 })
);

const Segment = Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,12}$/u));

const LoopbackHost = Schema.Literals(["127.0.0.1", "localhost", "[::1]"]);

it.prop(
  "any http redirect on an exact loopback host is acceptable",
  {
    host: LoopbackHost,
    path: Segment,
    port: Port,
  },
  ({ host, path, port }) => {
    const uri = `http://${host}:${port}/${path}`;

    expect(isLoopbackHttpRedirect(uri)).toBe(true);
    expect(isAcceptableRedirect(uri)).toBe(true);
  }
);

it.prop(
  "http redirects on any other host are refused, including loopback lookalikes",
  {
    label: Segment,
    lookalike: LoopbackHost,
    port: Port,
  },
  ({ label, lookalike, port }) => {
    const hosts = [
      `${label}.example`,
      `${lookalike}.${label}.example`,
      `${label}.${lookalike}`,
      `${lookalike}@${label}.example`,
      `${label}@${lookalike}.${label}.example`,
    ];

    for (const host of hosts) {
      expect(isAcceptableRedirect(`http://${host}:${port}/cb`)).toBe(false);
    }
  }
);

it.prop(
  "https redirects are acceptable off loopback and refused on loopback",
  {
    host: LoopbackHost,
    label: Segment,
  },
  ({ host, label }) => {
    expect(isAcceptableRedirect(`https://${label}.example/cb`)).toBe(true);
    expect(isAcceptableRedirect(`https://${host}/cb`)).toBe(false);
  }
);

it.prop(
  "fragments and embedded credentials are refused even on loopback",
  {
    host: LoopbackHost,
    label: Segment,
  },
  ({ host, label }) => {
    expect(isAcceptableRedirect(`http://${host}/cb#${label}`)).toBe(false);
    expect(isAcceptableRedirect(`http://${label}:${label}@${host}/cb`)).toBe(
      false
    );
  }
);
