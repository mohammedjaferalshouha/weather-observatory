/**
 * DWD's GeoServer defaults REFERENCE_TIME to the newest model run even while that run
 * is still being ingested, so most forecast steps return ServiceException images.
 * We pin every request to the newest run that is old enough to be complete.
 */
// AICON runs every 3 h, but the intermediate runs (03/09/15/21 UTC) only reach about
// +48 h (verified 30 Nov 2026: 09Z/15Z fail at +54 h, 06Z/12Z reach +120 h).
// So both models are pinned to the main 00/06/12/18 UTC runs, at least 8 h old.
const RUN_RULES: Array<{ prefix: string; intervalHours: number; minAgeHours: number }> = [
  { prefix: 'Aicon_', intervalHours: 6, minAgeHours: 8 },
  { prefix: 'Icon_', intervalHours: 6, minAgeHours: 8 }
];

const iso = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, '.000Z');

export function dwdReferenceTime(layer: string, now = Date.now()): string {
  const rule = RUN_RULES.find((candidate) => layer.startsWith(candidate.prefix)) ?? RUN_RULES[1];
  const stepMs = rule.intervalHours * 3600000;
  const run = Math.floor((now - rule.minAgeHours * 3600000) / stepMs) * stepMs;
  return iso(new Date(run));
}

/**
 * Current completed whole hour (`<= now`) — never rounds forward into the future,
 * and stays within < 60 min of real Amman time (never 2+ hours behind!).
 */
export function mapNowHour(now = Date.now()): number {
  const hour = 3600000;
  return Math.floor(now / hour) * hour;
}

/**
 * ONE time rule for every instant map field, every model and every card:
 * "Now" (`hours === 0`) anchors to the current completed whole hour (`mapNowHour`),
 * and future lead steps advance from that base hour.
 */
export function mapStepTime(hours: number, now = Date.now()): number {
  const baseHour = mapNowHour(now);
  if (hours <= 0) return baseHour;
  return baseHour + Math.round(hours) * 3600000;
}

/** Valid time for a lead of `hours` from now, snapped to the layer's time step (never rounding Now forward). */
export function forecastValidTime(hours: number, layer: string, now = Date.now()): string {
  const stepHours = layer === 'UVI_Global_CL' ? 24 : layer.includes('06H') ? 6 : 3;
  const stepMs = stepHours * 3600000;
  let target = now + hours * 3600000;
  if (layer === 'UVI_Global_CL') {
    const day = 24 * 3600000;
    const lastFullDay = Math.floor((now - 12 * 3600000) / day) * day + 2 * day;
    target = Math.min(target, lastFullDay);
  }
  const snapped = layer.includes('06H')
    ? (hours <= 0 ? Math.floor(target / stepMs) * stepMs : Math.ceil(target / stepMs) * stepMs)
    : layer === 'UVI_Global_CL'
      ? Math.floor(target / stepMs) * stepMs
      : mapStepTime(hours, now);
  return iso(new Date(snapped));
}
