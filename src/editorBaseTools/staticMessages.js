// "Static" CAN IDs: fewer than 5% of the frames carry a new payload vs the previous frame of the same
// channel & ID (the first frame counts as a change). Good candidates for the Simple prescaler (FW 01.10+),
// which logs every payload change and otherwise ~1 frame/s. Same rule as the canedge-raw-overview /
// canedge-config skills. J1939 transport protocol IDs are never static: TP.CM / ETP.CM change rarely,
// but every segment is needed to reassemble multi-frame messages (e.g. DM1)
export const STATIC_MAX_CHANGES_PCT = 5;

// J1939 TP.CM 0xEC00, TP.DT 0xEB00, ETP.CM 0xC800, ETP.DT 0xC700 (DP/EDP = 0)
const J1939_TRANSPORT_PFS = [0xEC, 0xEB, 0xC8, 0xC7];

export const isJ1939TransportId = (idInt) =>
  idInt > 0x7FF && J1939_TRANSPORT_PFS.includes((idInt >> 16) & 0x3FF);

export const changesPct = (changes, frames) => (frames > 0 ? (100 * changes) / frames : null);

export const isStaticId = (idInt, changes, frames) => {
  const pct = changesPct(changes, frames);
  return pct !== null && pct < STATIC_MAX_CHANGES_PCT && !isJ1939TransportId(idInt);
};

// Aggregate frames per channel & ID: count, MF4-weighted size and payload changes
export const aggregateFramesById = (frames, frameWeight) => {
  const channelIdMap = new Map();
  let totalWeight = 0;
  for (const frame of frames) {
    const channel = `CAN${frame.busChannel}`;
    const key = `${channel}_${frame.id}`;
    const weight = frameWeight(frame.dataLength);
    totalWeight += weight;
    const entry = channelIdMap.get(key);
    if (entry) {
      entry.count += 1;
      entry.totalWeight += weight;
      if (frame.dataBytes !== entry.lastData) {
        entry.changes += 1;
        entry.lastData = frame.dataBytes;
      }
    } else {
      channelIdMap.set(key, {
        channel,
        id: frame.id,
        idInt: parseInt(frame.id, 16),
        count: 1,
        changes: 1,
        lastData: frame.dataBytes,
        totalWeight: weight,
        dataLength: frame.dataLength,
        selected: false,
      });
    }
  }
  const entries = Array.from(channelIdMap.values()).map(({ lastData, ...entry }, index) => ({
    ...entry,
    uniqueId: index,
    percentage: totalWeight > 0 ? (entry.totalWeight / totalWeight) * 100 : 0,
    isStatic: isStaticId(entry.idInt, entry.changes, entry.count),
  }));
  entries.sort((a, b) => b.percentage - a.percentage);
  return { entries, totalWeight };
};
