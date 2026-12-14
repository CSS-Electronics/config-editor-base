const GNSS_MOVEMENT_ID = 0x6d;
const GNSS_MOVEMENT_FILTER = { name: "GnssMovement", state: 1, type: 0, id_format: 0, method: 0, f1: "6D", f2: "6D", prescaler_type: 0 };

// The movement control signal needs GnssMovement (0x6D) to be recorded on CAN-internal: if no enabled
// 11-bit acceptance filter covers it, a GnssMovement filter is inserted (in ID order). Returns a new config.
export const ensureGnssMovementFilter = (config) => {
  const internal = config && config.can_internal;
  const filters = internal && internal.filter && internal.filter.id;
  if (!Array.isArray(filters)) return { config, added: false };
  const covers = (f) => {
    if (!f || f.state !== 1 || f.type !== 0 || f.id_format === 1) return false;
    const f1 = parseInt(f.f1, 16);
    const f2 = parseInt(f.f2, 16);
    return f.method === 1 ? (f1 & f2) === (GNSS_MOVEMENT_ID & f2) : f1 <= GNSS_MOVEMENT_ID && GNSS_MOVEMENT_ID <= f2;
  };
  if (filters.some(covers)) return { config, added: false };
  const newFilters = filters.slice();
  const idx = newFilters.findIndex((f) => f && f.id_format !== 1 && parseInt(f.f1, 16) > GNSS_MOVEMENT_ID);
  newFilters.splice(idx === -1 ? newFilters.length : idx, 0, { ...GNSS_MOVEMENT_FILTER });
  return {
    config: { ...config, can_internal: { ...internal, filter: { ...internal.filter, id: newFilters } } },
    added: true,
  };
};
