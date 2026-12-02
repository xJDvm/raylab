import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseJobEvent, parseScenes } from "../src/api.js";

describe("parseJobEvent", () => {
  it("parses a pass event, with or without a noise estimate", () => {
    expect(parseJobEvent('{"type":"pass","pass":0,"spp":4,"noise":null,"ms":12.5}')).toEqual({
      type: "pass",
      pass: 0,
      spp: 4,
      noise: null,
      ms: 12.5,
    });
    expect(parseJobEvent('{"type":"pass","pass":1,"spp":8,"noise":0.02,"ms":9}')).toEqual({
      type: "pass",
      pass: 1,
      spp: 8,
      noise: 0.02,
      ms: 9,
    });
  });

  it("parses the terminal events", () => {
    expect(parseJobEvent('{"type":"done"}')).toEqual({ type: "done" });
    expect(parseJobEvent('{"type":"cancelled"}')).toEqual({ type: "cancelled" });
  });

  it("parses an error message and truncates it to 256 characters", () => {
    expect(parseJobEvent('{"type":"error","message":"boom"}')).toEqual({
      type: "error",
      message: "boom",
    });
    const long = JSON.stringify({ type: "error", message: "x".repeat(1000) });
    const event = parseJobEvent(long);
    expect(event).toEqual({ type: "error", message: "x".repeat(256) });
  });

  it("rejects payloads that are not strings, are too long or are not JSON", () => {
    expect(() => parseJobEvent(42)).toThrow("not valid");
    expect(() => parseJobEvent(`{"type":"done","pad":"${"x".repeat(5000)}"}`)).toThrow(
      "not valid",
    );
    expect(() => parseJobEvent("{")).toThrow("not JSON");
    expect(() => parseJobEvent("[]")).toThrow("not an object");
  });

  it("rejects unknown event types and malformed pass fields", () => {
    expect(() => parseJobEvent('{"type":"ping"}')).toThrow("unknown");
    expect(() => parseJobEvent('{"type":"error"}')).toThrow("no message");
    const badPass = [
      '{"type":"pass","pass":-1,"spp":1,"noise":null,"ms":1}',
      '{"type":"pass","pass":0.5,"spp":1,"noise":null,"ms":1}',
      '{"type":"pass","pass":0,"spp":"4","noise":null,"ms":1}',
      '{"type":"pass","pass":0,"spp":1,"noise":-1,"ms":1}',
      '{"type":"pass","pass":0,"spp":1,"noise":"0.1","ms":1}',
      '{"type":"pass","pass":0,"spp":1,"noise":null,"ms":-1}',
      '{"type":"pass","pass":0,"spp":1,"noise":null}',
    ];
    for (const raw of badPass) {
      expect(() => parseJobEvent(raw)).toThrow("invalid fields");
    }
  });

  it("round-trips every valid pass event", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 4095 }),
        fc.nat({ max: 1_000_000 }),
        fc.option(fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }), {
          nil: null,
        }),
        fc.double({ min: 0, max: 1e7, noNaN: true, noDefaultInfinity: true }),
        (pass, spp, noise, ms) => {
          const payload = JSON.stringify({ type: "pass", pass, spp, noise, ms });
          expect(parseJobEvent(payload)).toEqual({ type: "pass", pass, spp, noise, ms });
        },
      ),
    );
  });
});

describe("parseScenes", () => {
  it("parses the scene list of the server", () => {
    expect(
      parseScenes({
        scenes: [
          { id: "cornell", name: "Cornell box", primitives: 9 },
          { id: "bvh-stress", name: "BVH stress", primitives: 5000 },
        ],
      }),
    ).toEqual([
      { id: "cornell", name: "Cornell box", primitives: 9 },
      { id: "bvh-stress", name: "BVH stress", primitives: 5000 },
    ]);
  });

  it("accepts an empty list", () => {
    expect(parseScenes({ scenes: [] })).toEqual([]);
  });

  it("rejects a reply without a scene array", () => {
    expect(() => parseScenes(null)).toThrow("not valid");
    expect(() => parseScenes({ scenes: "cornell" })).toThrow("not valid");
  });

  it("rejects malformed entries", () => {
    const bad = [
      { id: "Cornell", name: "x", primitives: 1 },
      { id: "cornell", name: "", primitives: 1 },
      { id: "cornell", name: "x", primitives: -1 },
      { id: "cornell", name: "x", primitives: 1.5 },
      { id: "cornell", primitives: 1 },
      "cornell",
    ];
    for (const entry of bad) {
      expect(() => parseScenes({ scenes: [entry] })).toThrow("scene");
    }
  });

  it("rejects lists longer than 64 entries", () => {
    const entry = { id: "cornell", name: "x", primitives: 1 };
    expect(() => parseScenes({ scenes: Array.from({ length: 65 }, () => entry) })).toThrow(
      "not valid",
    );
  });
});
