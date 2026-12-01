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
 * ONE time rule for every instant map field, every model and every card (1 Dec 2026: at
 * 22:30 the +24 step showed 22:00, 23:00 or 00:00 depending on the model). The step's time is
 * the 3-hourly slot (00, 03 … 21 UTC) nearest to now + step, a tie going to the earlier slot.
 * Every source has those slots (DWD AICON is 3-hourly; GEM/JMA keep them further out).
 */
export function mapStepTime(hours: number, now = Date.now()): number {
  const slot = 3 * 3600000;
  const target = now + hours * 3600000;
  const below = Math.floor(target / slot) * slot;
  return target - below > slot / 2 ? below + slot : below;
}

/** Valid time for a lead of `hours` from now, snapped to the layer's time step. */
export function forecastValidTime(hours: number, layer: string, now = Date.now()): string {
  const stepHours = layer === 'UVI_Global_CL' ? 24 : layer.includes('06H') ? 6 : 3;
  const stepMs = stepHours * 3600000;
  let target = now + hours * 3600000;
  if (layer === 'UVI_Global_CL') {
    // The daily UV run covers its own day + 2 full days; the 3rd day is only partly
    // filled (verified 30 Nov 2026: 03 Dec covered about a quarter of the globe and not
    // the Middle East). Clamp to the last full day, assuming the run for a day
    // is published within 12 h.
    const day = 24 * 3600000;
    const lastFullDay = Math.floor((now - 12 * 3600000) / day) * day + 2 * day;
    target = Math.min(target, lastFullDay);
  }
  // 6-hour totals: use the window that ends at or after the requested hour.
  const snapped = layer.includes('06H')
    ? Math.ceil(target / stepMs) * stepMs
    : layer === 'UVI_Global_CL'
      ? Math.floor(target / stepMs) * stepMs
      // Instant fields: the shared 3-hourly step time (same for every model).
      : mapStepTime(hours, now);
  return iso(new Date(snapped));
}
