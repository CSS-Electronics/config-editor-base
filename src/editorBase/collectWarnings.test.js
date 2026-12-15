import { collectConfigurationWarnings, findJ1939TpPrescaleFilters } from "./actions";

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

    it("warns on explicit prescaled TP filters (range and mask, any prescaler type)", () => {
      const w = tpWarnings([flt("TPDT", 0, "18EBFF00", "18EBFFFF", 2, { prescaler_value: 1000 }), allExt(0)]);
      expect(w.length).toBe(1);
      expect(w[0]).toContain("CAN CH1");
      expect(w[0]).toContain("'TPDT'");
      expect(tpWarnings(tpPassThrough.map((f) => ({ ...f, prescaler_type: 4 })))[0]).toContain("'TP.CM', 'TP.DT'");
      expect(tpWarnings([flt("TPCM", 1, "EC0000", "FF0000", 1, { prescaler_value: 5 })]).length).toBe(1);
    });
    it("does not warn for a broad prescaled filter that merely covers the TP PGNs", () => {
      expect(tpWarnings([allExt(4)])).toEqual([]);
      expect(tpWarnings([flt("Wide", 0, "18EA0000", "18ECFFFF", 4)])).toEqual([]);
      expect(tpWarnings([flt("PrioOnly", 1, "18EB0000", "1C000000", 4)])).toEqual([]);
    });
    it("does not warn on default configs (no prescalers) - regression: always warned in 4.1.0 dist", () => {
      expect(tpWarnings([flt("AllStandardID", 0, "0", "7FF", 0, { id_format: 0 }), allExt(0)])).toEqual([]);
      expect(findJ1939TpPrescaleFilters([allExt(0)])).toEqual([]);
    });
    it("does not warn without prescaler, for a prescaler on other IDs, or a disabled/reject/11-bit filter", () => {
      expect(tpWarnings(tpPassThrough)).toEqual([]);
      expect(tpWarnings([flt("EEC1", 1, "CF00400", "3FFFF00", 4)])).toEqual([]);
      const tp4 = tpPassThrough.map((f) => ({ ...f, prescaler_type: 4 }));
      expect(tpWarnings(tp4.map((f) => ({ ...f, state: 0 })))).toEqual([]);
      expect(tpWarnings(tp4.map((f) => ({ ...f, type: 1 })))).toEqual([]);
      expect(tpWarnings(tp4.map((f) => ({ ...f, id_format: 0 })))).toEqual([]);
    });
  });
});
