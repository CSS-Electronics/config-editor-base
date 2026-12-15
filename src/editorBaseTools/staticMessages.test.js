import { aggregateFramesById, isStaticId, isJ1939TransportId } from "./staticMessages";

const frames = (busChannel, id, payloads) =>
  payloads.map((dataBytes) => ({ busChannel, id, dataBytes, dataLength: dataBytes.length / 2 }));
const repeat = (n, v) => Array.from({ length: n }, () => v);

describe("static messages", () => {
  it("tags IDs where < 5% of the frames carry a new payload", () => {
    const { entries } = aggregateFramesById(
      [
        ...frames(1, "123", [...repeat(30, "0102"), ...repeat(30, "0103")]), // 2 changes / 60 = 3.3%
        ...frames(1, "124", [...repeat(10, "AA"), ...repeat(10, "BB")]), // 2 / 20 = 10%
        ...frames(2, "123", ["01", "02", "01", "02"]), // toggling: 100%
      ],
      () => 1
    );
    const byKey = Object.fromEntries(entries.map((e) => [`${e.channel}_${e.id}`, e]));
    expect(byKey.CAN1_123).toMatchObject({ count: 60, changes: 2, isStatic: true });
    expect(byKey.CAN1_124).toMatchObject({ changes: 2, isStatic: false });
    expect(byKey.CAN2_123).toMatchObject({ changes: 4, isStatic: false });
    expect(entries.every((e) => !("lastData" in e))).toBe(true);
  });

  it("counts a data length change as a payload change", () => {
    const { entries } = aggregateFramesById(frames(1, "1", ["01", "0100", "0100"]), () => 1);
    expect(entries[0].changes).toBe(2);
  });

  it("never tags J1939 transport protocol IDs (TP / ETP) as static", () => {
    expect(isJ1939TransportId(0x1CECFF00)).toBe(true);
    expect(isJ1939TransportId(0x18EBFF00)).toBe(true);
    expect(isJ1939TransportId(0x18C8FF00)).toBe(true);
    expect(isJ1939TransportId(0x18C7FF00)).toBe(true);
    expect(isJ1939TransportId(0x0CF00400)).toBe(false);
    expect(isJ1939TransportId(0x7EB)).toBe(false);
    expect(isStaticId(0x1CECFF00, 1, 100)).toBe(false);
    expect(isStaticId(0x0CF00400, 1, 100)).toBe(true);
  });

  it("needs more than 20 identical frames (1 change / 20 frames = 5% is not < 5%)", () => {
    expect(isStaticId(0x100, 1, 20)).toBe(false);
    expect(isStaticId(0x100, 1, 21)).toBe(true);
  });
});
