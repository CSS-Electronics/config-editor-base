import { describe, it, expect } from "vitest";
import { ensureGnssMovementFilter } from "./ensureGnssMovementFilter";
import defaultConfig from "../../../dist/schema/DemoConfig/config-01.10.json";

const clone = (o) => JSON.parse(JSON.stringify(o));
const withFilters = (ids) => ({ ...clone(defaultConfig), can_internal: { ...clone(defaultConfig.can_internal), filter: { id: ids } } });
const names = (cfg) => cfg.can_internal.filter.id.map((f) => f.name);

describe("ensureGnssMovementFilter (OBD movement control signal)", () => {
  it("keeps the FW 01.10 default (GnssMovement already enabled)", () => {
    const { config, added } = ensureGnssMovementFilter(clone(defaultConfig));
    expect(added).toBe(false);
    expect(config.can_internal.filter.id).toEqual(defaultConfig.can_internal.filter.id);
  });

  it("inserts GnssMovement in ID order when missing, without mutating the input", () => {
    const ids = defaultConfig.can_internal.filter.id.filter((f) => f.name !== "GnssMovement");
    const input = withFilters(ids);
    const { config, added } = ensureGnssMovementFilter(input);
    expect(added).toBe(true);
    expect(names(config)).toEqual(names(defaultConfig));
    expect(input.can_internal.filter.id).toHaveLength(ids.length);
  });

  it("adds it when the covering filter is disabled or a rejection filter", () => {
    const base = { name: "x", type: 0, id_format: 0, method: 0, f1: "6D", f2: "6D", prescaler_type: 0 };
    expect(ensureGnssMovementFilter(withFilters([{ ...base, state: 0 }])).added).toBe(true);
    expect(ensureGnssMovementFilter(withFilters([{ ...base, state: 1, type: 1 }])).added).toBe(true);
  });

  it("treats a covering range or mask filter as sufficient", () => {
    const range = { name: "all", state: 1, type: 0, id_format: 0, method: 0, f1: "0", f2: "7FF", prescaler_type: 0 };
    const mask = { ...range, method: 1, f1: "60", f2: "7F0" };
    expect(ensureGnssMovementFilter(withFilters([range])).added).toBe(false);
    expect(ensureGnssMovementFilter(withFilters([mask])).added).toBe(false);
    expect(ensureGnssMovementFilter(withFilters([{ ...range, id_format: 1 }])).added).toBe(true);
  });
});
