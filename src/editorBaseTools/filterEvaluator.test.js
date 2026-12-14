import { describe, it, expect } from "vitest";
import { evaluateFilters } from "./filterEvaluator";
import { revisionAtLeast } from "../editorBase/utils";

const frame = (t, data, id = "100") => ({
  timestamp: t, busChannel: 1, id, ide: 0, rtr: 0, dataBytes: data, dataLength: data.length / 2
});

const config = (prescaler) => ({
  can_1: {
    filter: {
      remote_frames: 0,
      id: [{ name: "All", state: 1, type: 0, id_format: 0, method: 0, f1: "0", f2: "7FF", ...prescaler }]
    }
  }
});

const acceptedTimes = (frames, prescaler) =>
  evaluateFilters(frames, config(prescaler), "CANedge2").filteredFrames.map((f) => f.timestamp);

describe("SIMPLE prescaler (type 4, mirrors cMsgPrescalerSimple.c)", () => {
  it("records a static message at least once per second, measured from the last recorded frame", () => {
    // static payload every 300 ms -> recorded at 0, 1.2, 2.4 s (next arrival >= 1000 ms after last record)
    const frames = Array.from({ length: 10 }, (_, i) => frame(1000 + i * 0.3, "0102030405060708"));
    expect(acceptedTimes(frames, { prescaler_type: 4 }).map((t) => +(t - 1000).toFixed(1))).toEqual([0, 1.2, 2.4]);
  });

  it("records any byte change and restarts the 1 s window", () => {
    const frames = [
      frame(1000.0, "0000"),
      frame(1000.1, "0000"),
      frame(1000.2, "0001"), // change -> recorded
      frame(1001.1, "0001"), // 900 ms since last record -> dropped
      frame(1001.2, "0001") // 1000 ms -> recorded
    ];
    expect(acceptedTimes(frames, { prescaler_type: 4 })).toEqual([1000.0, 1000.2, 1001.2]);
  });

  it("records a data length change even if the shared bytes are equal", () => {
    const frames = [frame(1000.0, "0000"), frame(1000.1, "000000")];
    expect(acceptedTimes(frames, { prescaler_type: 4 })).toHaveLength(2);
  });

  it("tracks state per ID", () => {
    const frames = [frame(1000.0, "00", "100"), frame(1000.1, "00", "200"), frame(1000.2, "00", "100")];
    expect(evaluateFilters(frames, config({ prescaler_type: 4 }), "CANedge2").filteredFrames).toHaveLength(2);
  });
});

describe("revisionAtLeast", () => {
  it("compares MM.mm revisions numerically", () => {
    expect(revisionAtLeast("01.10", "01.09")).toBe(true);
    expect(revisionAtLeast("01.09", "01.09")).toBe(true);
    expect(revisionAtLeast("01.08", "01.09")).toBe(false);
    expect(revisionAtLeast("02.00", "01.10")).toBe(true);
    expect(revisionAtLeast(null, "01.09")).toBe(false);
    expect(revisionAtLeast("1.10", "01.09")).toBe(false);
  });
});
