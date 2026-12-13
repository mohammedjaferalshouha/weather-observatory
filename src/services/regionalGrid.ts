import { mapNowHour, mapStepTime } from './dwdRuns';
import { fetchModelRunTimes } from './weatherService';
/**
 * Cached Open-Meteo multi-point grids over the Middle East, one per forecast model.
 * They feed the map when a model button is selected (temperature, 6-hour rain, cloud
 * forecast, wind, humidity, pressure + isobars + L/H tracks, thunderstorm potential).
 *
 * Grid: 1.5°, lat 19.5–42, lon 15–57 = 16 × 29 = 464 points (west edge moved from 24° to 15° on
 * 1 Dec 2026: at 1920 px the Levant view reaches ~15°E and the old edge showed as a hard cut).
 * Open-Meteo counts one call per point (x-ratelimit-cost = number of points, up to 10
 * variables), so one model load ≈ 464 of the free 10,000 calls/day per IP. A model is
 * only loaded when it is actually needed (lazy), and kept 60 minutes.
 */
export type GridVariable =
  | 'temperature_2m'
  | 'precipitation'
  | 'cloud_cover'
  | 'wind_speed_10m'
  | 'wind_direction_10m'
  | 'relative_humidity_2m'
  | 'pressure_msl'
  | 'cape';

export type GridModelKey = 'ecmwf' | 'gfs' | 'icon' | 'gem' | 'jma';

export const GRID_MODELS: Record<GridModelKey, { api: string; meta: string; ar: string; en: string }> = {
  ecmwf: { api: 'ecmwf_ifs025', meta: 'ecmwf_ifs025', ar: 'الأوروبي ECMWF', en: 'European ECMWF' },
  gfs: { api: 'gfs_seamless', meta: 'ncep_gfs025', ar: 'الأمريكي GFS', en: 'American GFS' },
  icon: { api: 'icon_seamless', meta: 'dwd_icon', ar: 'الألماني ICON', en: 'German ICON' },
  gem: { api: 'gem_global', meta: 'cmc_gem_gdps_15km', ar: 'الكندي GEM', en: 'Canadian GEM' },
  jma: { api: 'jma_gsm', meta: 'jma_gsm', ar: 'الياباني JMA', en: 'Japanese JMA' }
};

/** Backwards-compatible: the default grid (clouds, CAPE, L/H for the blend) is ECMWF. */
export const GRID_MODEL = GRID_MODELS.ecmwf.api;
export const GRID_DOMAIN = { latMin: 19.5, latMax: 42, lonMin: 15, lonMax: 57, step: 1.5 };
export const EDGE_FADE = 2;
export const GRID_CACHE_TTL = 60 * 60 * 1000;
const VARIABLES: GridVariable[] = [
  'temperature_2m',
  'precipitation',
  'cloud_cover',
  'wind_speed_10m',
  'wind_direction_10m',
  'relative_humidity_2m',
  'pressure_msl',
  'cape'
];
/** Hours before "now" included, so the 6-hour rain total at "Now" is complete. */
const PAST_HOURS = 6;

export interface RegionalGrid {
  model: GridModelKey;
  expiresAt: number;
  /** Model run (initialisation) time, ISO, when Open-Meteo reports it. */
  runTime?: string;
  lats: number[];
  lons: number[];
  times: string[];
  /** values[variable][t][latIndex][lonIndex] */
  values: Record<GridVariable, number[][][]>;
}

const cache = new Map<GridModelKey, RegionalGrid>();
const pending = new Map<GridModelKey, Promise<RegionalGrid>>();

async function fetchRunTime(model: GridModelKey): Promise<string | undefined> {
  try {
    const shared = await fetchModelRunTimes();
    if (shared[model]) return shared[model] ?? undefined;
  } catch {
    // Fall back to direct metadata lookup below if shared fetch fails.
  }
  try {
    const response = await fetch(`https://api.open-meteo.com/data/${GRID_MODELS[model].meta}/static/meta.json`);
    if (!response.ok) return undefined;
    const meta = await response.json();
    return typeof meta.last_run_initialisation_time === 'number'
      ? new Date(meta.last_run_initialisation_time * 1000).toISOString()
      : undefined;
  } catch {
    return undefined;
  }
}

/** Fills isolated missing points with the mean of their neighbours (models like GEM have a few gaps). */
function fillGaps(field: number[][]) {
  return field.map((row, i) => row.map((value, j) => {
    if (Number.isFinite(value)) return value;
    let sum = 0;
    let count = 0;
    for (let di = -1; di <= 1; di += 1) for (let dj = -1; dj <= 1; dj += 1) {
      const neighbour = field[i + di]?.[j + dj];
      if (Number.isFinite(neighbour)) { sum += neighbour; count += 1; }
    }
    return count >= 3 ? sum / count : Number.NaN;
  }));
}

async function requestGrid(model: GridModelKey): Promise<RegionalGrid> {
  const lats: number[] = [];
  const lons: number[] = [];
  for (let lat = GRID_DOMAIN.latMin; lat <= GRID_DOMAIN.latMax; lat += GRID_DOMAIN.step) lats.push(lat);
  for (let lon = GRID_DOMAIN.lonMin; lon <= GRID_DOMAIN.lonMax; lon += GRID_DOMAIN.step) lons.push(lon);
  const pointLats: number[] = [];
  const pointLons: number[] = [];
  lats.forEach((lat) => lons.forEach((lon) => { pointLats.push(lat); pointLons.push(lon); }));
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', pointLats.join(','));
  url.searchParams.set('longitude', pointLons.join(','));
  url.searchParams.set('hourly', VARIABLES.join(','));
  url.searchParams.set('models', GRID_MODELS[model].api);
  url.searchParams.set('past_hours', String(PAST_HOURS));
  url.searchParams.set('forecast_hours', '80');
  url.searchParams.set('wind_speed_unit', 'kn');
  url.searchParams.set('timezone', 'UTC');
  const [response, runTime] = await Promise.all([fetch(url), fetchRunTime(model)]);
  if (!response.ok) throw new Error(`REGIONAL_GRID_${response.status}`);
  const payload = await response.json();
  const list = Array.isArray(payload) ? payload : [payload];
  const times: string[] = list[0]?.hourly?.time ?? [];
  const values = {} as Record<GridVariable, number[][][]>;
  VARIABLES.forEach((variable) => {
    values[variable] = times.map((_, t) => fillGaps(lats.map((__, i) => lons.map((___, j) => {
      const value = list[i * lons.length + j]?.hourly?.[variable]?.[t];
      return typeof value === 'number' ? value : Number.NaN;
    }))));
  });
  return { model, expiresAt: Date.now() + GRID_CACHE_TTL, runTime, lats, lons, times, values };
}

export async function loadModelGrid(model: GridModelKey = 'ecmwf'): Promise<RegionalGrid> {
  const cached = cache.get(model);
  if (cached && cached.expiresAt > Date.now()) return cached;
  // One in-flight request per model, shared by every layer that needs it.
  let request = pending.get(model);
  if (!request) {
    request = requestGrid(model)
      .then((grid) => { cache.set(model, grid); return grid; })
      .finally(() => { pending.delete(model); });
    pending.set(model, request);
  }
  return request;
}

/** The ECMWF grid (kept for the existing callers). */
export async function loadRegionalGrid(signal?: AbortSignal): Promise<RegionalGrid> {
  void signal;
  return loadModelGrid('ecmwf');
}

/**
 * Index of the grid hour for a step: the shared 3-hourly step time (mapStepTime), so every model
 * and the DWD map show the same hour. Fractional steps (smooth pressure animation) keep the
 * nearest whole hour. A missing hour falls to the nearest hour the grid has (never hour 0).
 */
export function gridIndexForHour(grid: RegionalGrid, forecastHour: number, now = Date.now()) {
  const target = Number.isInteger(forecastHour)
    ? mapStepTime(forecastHour, now)
    : Math.round((mapNowHour(now) + forecastHour * 3600000) / 3600000) * 3600000;
  let best = 0;
  let gap = Infinity;
  grid.times.forEach((time, index) => {
    const d = Math.abs(Date.parse(`${time}:00Z`) - target);
    if (d < gap) { gap = d; best = index; }
  });
  return best;
}

/** Index of the grid hour at an exact ISO time (whole hour), or -1. */
export function gridIndexForTime(grid: RegionalGrid, iso: string) {
  return grid.times.findIndex((time) => time.startsWith(iso.slice(0, 13)));
}

export const cachedGridRunTime = (model: GridModelKey = 'ecmwf') => cache.get(model)?.runTime;
/** Earliest expiry of the grids loaded so far (0 = none). */
export const cachedGridExpiry = () => {
  const expiries = [...cache.values()].map((grid) => grid.expiresAt);
  return expiries.length ? Math.min(...expiries) : 0;
};

/** Valid time (ISO) of the grid hour drawn for this step. */
export function gridValidTime(grid: RegionalGrid, forecastHour: number, now = Date.now()) {
  const time = grid.times[gridIndexForHour(grid, forecastHour, now)];
  return time ? `${time}:00Z` : undefined;
}

/** True when a variable is really provided for this hour (≥ 90 % of the grid has values). */
export function gridHasField(grid: RegionalGrid, variable: GridVariable, t: number) {
  const field = grid.values[variable]?.[t];
  if (!field) return false;
  let finite = 0;
  let total = 0;
  field.forEach((row) => row.forEach((value) => { total += 1; if (Number.isFinite(value)) finite += 1; }));
  return total > 0 && finite / total >= 0.9;
}

/**
 * 6-hour rain window, same rule as the DWD map and the point reading: the window ends at
 * the next 00/06/12/18 UTC at or after now + step. Returns the summed field and the window.
 */
export function rainWindow(grid: RegionalGrid, forecastHour: number, now = Date.now()) {
  const sixHours = 6 * 3600000;
  const baseMs = mapNowHour(now);
  // At "Now" (<= 0h) never round forward into the future: end at the unified completed whole hour.
  const endMs = forecastHour <= 0
    ? baseMs
    : Math.ceil((baseMs + forecastHour * 3600000) / sixHours) * sixHours;
  const end = new Date(endMs);
  const endIndex = gridIndexForTime(grid, end.toISOString());
  if (endIndex < 5) return null;
  const hours = grid.values.precipitation.slice(endIndex - 5, endIndex + 1);
  if (hours.length < 6) return null;
  const complete = hours.every((_, k) => gridHasField(grid, 'precipitation', endIndex - 5 + k));
  const field = grid.lats.map((_, i) => grid.lons.map((__, j) =>
    hours.reduce((sum, hour) => sum + (Number.isFinite(hour[i][j]) ? hour[i][j] : 0), 0)));
  return {
    field,
    complete,
    windowEnd: end.toISOString(),
    windowStart: new Date(end.getTime() - sixHours).toISOString()
  };
}

export interface ColourStop { value: number; color: [number, number, number, number] }

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/** Parses #RRGGBB, #RRGGBBAA or rgba(r, g, b, a) into 0–255 RGBA. */
export function parseColour(colour: string): [number, number, number, number] {
  const rgba = colour.match(/rgba?\(([^)]+)\)/);
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1].split(',').map((part) => part.trim());
    return [Number(r), Number(g), Number(b), Math.round(Number(a) * 255)];
  }
  const hex = colour.replace('#', '');
  const value = (k: number) => parseInt(hex.slice(k, k + 2), 16);
  return [value(0), value(2), value(4), hex.length >= 8 ? value(6) : 255];
}

const catmull = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));

/**
 * Bicubic (Catmull-Rom) value between grid points, clamped to the four surrounding values so
 * it never invents rain that is not there. Banded fields (rain) drawn with plain bilinear
 * interpolation showed diamond-shaped blobs (seen 1 Dec 2026); bicubic gives rounded shapes
 * with the same values at the grid points.
 */
function bicubicSample(field: number[][], i0: number, j0: number, di: number, dj: number) {
  const rows = field.length;
  const cols = field[0].length;
  const at = (i: number, j: number) => {
    const v = field[Math.min(rows - 1, Math.max(0, i))][Math.min(cols - 1, Math.max(0, j))];
    return Number.isFinite(v) ? v : 0;
  };
  const row = (i: number) => catmull(at(i, j0 - 1), at(i, j0), at(i, j0 + 1), at(i, j0 + 2), dj);
  const v = catmull(row(i0 - 1), row(i0), row(i0 + 1), row(i0 + 2), di);
  const a = at(i0, j0), b = at(i0, j0 + 1), c = at(i0 + 1, j0), d = at(i0 + 1, j0 + 1);
  return Math.min(Math.max(a, b, c, d), Math.max(Math.min(a, b, c, d), v));
}

/**
 * Renders a 2-D field (lat × lon on the grid) as a smooth PNG for a MapLibre `image`
 * source: bilinear interpolation, rows resampled in Web-Mercator so it lines up.
 * `discrete` = colour bands exactly like the legend (no blending between bands).
 */
export function renderFieldImage(grid: RegionalGrid, field: number[][], stops: ColourStop[], discrete = false, smoothPx = 4) {
  // Always use high-res canvas + clamped bicubic interpolation so GEM/JMA look smoothly blended at every zoom.
  const width = 1080;
  const height = 840;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context || !field) return null;
  const image = context.createImageData(width, height);
  const yTop = mercY(GRID_DOMAIN.latMax);
  const yBottom = mercY(GRID_DOMAIN.latMin);
  const colour = (value: number): number[] => {
    if (!Number.isFinite(value) || value < stops[0].value) return [0, 0, 0, 0];
    for (let k = stops.length - 1; k >= 0; k -= 1) if (value >= stops[k].value) {
      const next = stops[k + 1];
      if (discrete || !next) return stops[k].color;
      const f = (value - stops[k].value) / (next.value - stops[k].value);
      return stops[k].color.map((c, n) => c + (next.color[n] - c) * f);
    }
    return [0, 0, 0, 0];
  };
  for (let py = 0; py < height; py += 1) {
    const y = yTop + ((yBottom - yTop) * (py + 0.5)) / height;
    const lat = (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;
    const fi = (lat - GRID_DOMAIN.latMin) / GRID_DOMAIN.step;
    const i0 = Math.min(grid.lats.length - 2, Math.max(0, Math.floor(fi)));
    const di = Math.min(1, Math.max(0, fi - i0));
    for (let px = 0; px < width; px += 1) {
      const lon = GRID_DOMAIN.lonMin + ((GRID_DOMAIN.lonMax - GRID_DOMAIN.lonMin) * (px + 0.5)) / width;
      const fj = (lon - GRID_DOMAIN.lonMin) / GRID_DOMAIN.step;
      const j0 = Math.min(grid.lons.length - 2, Math.max(0, Math.floor(fj)));
      const dj = Math.min(1, Math.max(0, fj - j0));
      const v = bicubicSample(field, i0, j0, di, dj);
      const [r, g, b, a] = colour(v);
      // Soft edge: the grid covers the Middle East only; fade the last ~2° so the edge of the
      // drawn area does not look like a broken, hard-cut layer (seen 1 Dec 2026 at 1920 px).
      const edge = Math.min(lat - GRID_DOMAIN.latMin, GRID_DOMAIN.latMax - lat, lon - GRID_DOMAIN.lonMin, GRID_DOMAIN.lonMax - lon);
      const fade = edge >= EDGE_FADE ? 1 : Math.max(0, edge / EDGE_FADE);
      const o = (py * width + px) * 4;
      image.data[o] = r; image.data[o + 1] = g; image.data[o + 2] = b; image.data[o + 3] = a * fade;
    }
  }
  context.putImageData(image, 0, 0);
  // Subtle smoothing eliminates coarse 1.5° grid-cell edges without losing weather structure.
  let output = canvas;
  if (!discrete && smoothPx > 0) {
    const smooth = document.createElement('canvas');
    smooth.width = width;
    smooth.height = height;
    const smoothContext = smooth.getContext('2d');
    if (smoothContext && 'filter' in smoothContext) {
      smoothContext.filter = `blur(${smoothPx}px)`;
      smoothContext.drawImage(canvas, 0, 0);
      output = smooth;
    }
  }
  return {
    url: output.toDataURL('image/png'),
    coordinates: [
      [GRID_DOMAIN.lonMin, GRID_DOMAIN.latMax],
      [GRID_DOMAIN.lonMax, GRID_DOMAIN.latMax],
      [GRID_DOMAIN.lonMax, GRID_DOMAIN.latMin],
      [GRID_DOMAIN.lonMin, GRID_DOMAIN.latMin]
    ] as [[number, number], [number, number], [number, number], [number, number]]
  };
}

/** Kept for the existing callers: one variable at grid hour t. */
export function renderGridImage(grid: RegionalGrid, variable: GridVariable, t: number, stops: ColourStop[]) {
  const field = grid.values[variable][t];
  return field ? renderFieldImage(grid, field, stops) : null;
}

/** Clamped bicubic sample of a 2D regional field at (lon, lat); returns null outside domain or invalid. */
export function sampleRegionalFieldPoint(grid: RegionalGrid, field: number[][] | undefined, lon: number, lat: number): number | null {
  if (!field || !field.length || !field[0]?.length) return null;
  if (lat < GRID_DOMAIN.latMin || lat > GRID_DOMAIN.latMax || lon < GRID_DOMAIN.lonMin || lon > GRID_DOMAIN.lonMax) {
    return null;
  }
  const fi = (lat - GRID_DOMAIN.latMin) / GRID_DOMAIN.step;
  const fj = (lon - GRID_DOMAIN.lonMin) / GRID_DOMAIN.step;
  const i0 = Math.min(grid.lats.length - 2, Math.max(0, Math.floor(fi)));
  const j0 = Math.min(grid.lons.length - 2, Math.max(0, Math.floor(fj)));
  const di = Math.min(1, Math.max(0, fi - i0));
  const dj = Math.min(1, Math.max(0, fj - j0));
  const v = bicubicSample(field, i0, j0, di, dj);
  return Number.isFinite(v) ? v : null;
}

/** Instant scalar sample of a regional Open-Meteo model grid (GEM / JMA) at (lon, lat). */
export function sampleRegionalGridPoint(grid: RegionalGrid, variable: GridVariable, t: number, lon: number, lat: number): number | null {
  return sampleRegionalFieldPoint(grid, grid.values[variable]?.[t], lon, lat);
}

/** CAPE (J/kg) → thunderstorm potential colours. */
export const capeStops: ColourStop[] = [
  { value: 250, color: [255, 245, 120, 90] },
  { value: 500, color: [255, 200, 40, 150] },
  { value: 1000, color: [255, 120, 0, 185] },
  { value: 2000, color: [220, 20, 60, 210] },
  { value: 3000, color: [150, 0, 160, 225] }
];

/** Total cloud cover (%) → white/grey veil. */
export const cloudStops: ColourStop[] = [
  { value: 10, color: [120, 135, 160, 0] },
  { value: 30, color: [120, 135, 160, 95] },
  { value: 60, color: [95, 108, 135, 160] },
  { value: 90, color: [70, 80, 105, 210] }
];
