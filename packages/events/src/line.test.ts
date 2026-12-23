import { describe, expect, it } from "vitest";
import { encodeLine, LineProtocolError, parseLine } from "./line.js";

describe("@factory/events line codec", () => {
  it("round-trips valid driver log lines", () => {
    const raw = encodeLine(7, "2026-12-23T12:00:00.000Z", "stage.reported", {
      stage: "implementing",
      summary: "Adding tests",
    });
    const parsed = parseLine(raw);
    expect(parsed).toEqual({
      v: 1,
      seq: 7,
      at: "2026-12-23T12:00:00.000Z",
      type: "stage.reported",
      p: { stage: "implementing", summary: "Adding tests" },
    });
  });

  it("rejects malformed or unknown events", () => {
    expect(() => parseLine("{not-json")).toThrow(LineProtocolError);
    expect(() => parseLine(JSON.stringify({ v: 1, seq: 1, at: "now", type: "fake.event", p: {} }))).toThrow(
      LineProtocolError,
    );
    expect(() => parseLine(JSON.stringify({ v: 2, seq: 1, at: "now", type: "stage.reported", p: {} }))).toThrow(
      LineProtocolError,
    );
  });
});
