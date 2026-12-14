import { collectConfigurationWarnings } from "./actions";

describe("collectConfigurationWarnings", () => {
  it("collects warnings from a CANedge config without dispatching alerts", () => {
    // https endpoint on port 80 -> checkConfigTls; period <= delay -> transmit check
    const content = {
      can_1: {
        transmit: [{ name: "t1", state: 1, period: 10, delay: 10 }],
        phy: { mode: 0 },
        filter: { id: [{ name: "f1", state: 1 }] },
      },
      can_2: {
        transmit: [],
        phy: { mode: 0 },
        filter: { id: [{ name: "f1", state: 1 }] },
      },
      connect: {
        s3: { server: { endpoint: "https://s3.example.com", port: 80 } },
      },
    };

    const warnings = collectConfigurationWarnings(content);

    expect(warnings.length).toBeGreaterThanOrEqual(2);
    expect(warnings.some((w) => w.includes("TLS"))).toBe(true);
    expect(warnings.some((w) => w.includes("period <= delay"))).toBe(true);
    warnings.forEach((w) => expect(typeof w).toBe("string"));
  });

  it("returns an empty list for an unremarkable config", () => {
    const content = {
      can_1: { transmit: [], phy: { mode: 0 }, filter: { id: [{ name: "f1", state: 1 }] } },
      can_2: { transmit: [], phy: { mode: 0 }, filter: { id: [{ name: "f1", state: 1 }] } },
    };
    expect(collectConfigurationWarnings(content)).toEqual([]);
  });

  it("warns (non-blocking) when the S3 OTA update interval is disabled (sync.ota == 0)", () => {
    const content = {
      can_1: { transmit: [], phy: { mode: 0 }, filter: { id: [{ name: "f1", state: 1 }] } },
      can_2: { transmit: [], phy: { mode: 0 }, filter: { id: [{ name: "f1", state: 1 }] } },
      connect: {
        s3: {
          sync: { ota: 0, heartbeat: 300, logfiles: 1 },
          server: { endpoint: "http://s3.example.com", port: 80 },
        },
      },
    };
    const warnings = collectConfigurationWarnings(content);
    expect(warnings.some((w) => w.includes("OTA") && w.includes("disables"))).toBe(true);
  });
  describe("J1939 TP prescaler check", () => {
    const flt = (name, method, f1, f2, prescaler_type = 0, extra = {}) =>
      ({ name, state: 1, type: 0, id_format: 1, method, f1, f2, prescaler_type, ...extra });
    const cfg = (ids) => ({
      can_1: { transmit: [], phy: { mode: 0 }, filter: { id: ids } },
      can_2: { transmit: [], phy: { mode: 0 }, filter: { id: [] } },
    });
    const tpWarnings = (ids) => collectConfigurationWarnings(cfg(ids)).filter((w) => w.includes("J1939 transport protocol"));
    const allExt = (p) => flt("AllExtendedID", 0, "0", "1FFFFFFF", p);
    const tpPassThrough = [flt("TP.CM", 1, "EC0000", "3FF0000"), flt("TP.DT", 1, "EB0000", "3FF0000")];

    it("warns on a broad Simple prescaler covering the TP PGNs", () => {
      const w = tpWarnings([allExt(4)]);
      expect(w.length).toBe(1);
      expect(w[0]).toContain("CAN CH1");
      expect(w[0]).toContain("'AllExtendedID'");
    });
    it("warns on an explicit prescaled TP.DT filter", () => {
      const w = tpWarnings([flt("TPDT", 0, "18EBFF00", "18EBFF00", 2, { prescaler_value: 1000 }), allExt(0)]);
      expect(w.length).toBe(1);
      expect(w[0]).toContain("'TPDT'");
    });
    it("does not warn when TP filters without prescaler are above the broad prescaler", () => {
      expect(tpWarnings([...tpPassThrough, allExt(4)])).toEqual([]);
    });
    it("does not warn without prescalers, for a prescaler on other IDs, or a disabled/reject filter", () => {
      expect(tpWarnings([allExt(0)])).toEqual([]);
      expect(tpWarnings([flt("EEC1", 1, "CF00400", "3FFFF00", 4), allExt(0)])).toEqual([]);
      expect(tpWarnings([{ ...allExt(4), state: 0 }])).toEqual([]);
      expect(tpWarnings([...tpPassThrough.map((f) => ({ ...f, type: 1 })), allExt(4)])).toEqual([]);
    });
    it("only warns for 29-bit filters", () => {
      expect(tpWarnings([{ ...allExt(4), id_format: 0, f2: "7FF" }])).toEqual([]);
    });
  });
});
